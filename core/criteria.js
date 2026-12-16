// Scope: success assertions for authorized browser-based PoCs.
const { redactUrl, redactText } = require('../report/reporting');
const { CriterionOutcome } = require('./outcomes');
const { isDurationLimit } = require('./scheduling');

/** Attach before navigation so fast beacons and redirects cannot be missed. */
function observeResponse(page, expectation, redactor = { url: redactUrl }) {
  if (!expectation) return null;
  let matched;
  let notify;
  const listener = response => {
    if (
      !matched &&
      response.url().includes(expectation.urlIncludes) &&
      (expectation.status === undefined || response.status() === expectation.status)
    ) {
      matched = { url: redactor.url(response.url()), status: response.status() };
      notify?.(matched);
    }
  };
  page.on('response', listener);
  return {
    async wait(timeoutMs, signal) {
      signal?.throwIfAborted();
      if (matched) return matched;
      let timer;
      let abort;
      try {
        return await new Promise((resolve, reject) => {
          notify = resolve;
          timer = setTimeout(() => {
            const error = new Error(
              'Expected response was not observed within the criteria timeout'
            );
            error.name = 'TimeoutError';
            reject(error);
          }, timeoutMs);
          abort = () => reject(signal.reason);
          signal?.addEventListener('abort', abort, { once: true });
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        notify = undefined;
      }
    },
    close() {
      page.off('response', listener);
    }
  };
}

async function checkCriteria(
  page,
  expect,
  status,
  observation,
  timeoutMs,
  signal,
  redactor = { text: redactText }
) {
  const checks = [];
  if (expect.status !== undefined)
    checks.push(
      Promise.resolve({
        type: 'http_status',
        outcome: status === expect.status ? CriterionOutcome.PASSED : CriterionOutcome.FAILED,
        expected: expect.status,
        observed: status
      })
    );
  async function check(type, expected, operation) {
    try {
      const observed = await operation();
      return { type, outcome: CriterionOutcome.PASSED, expected, observed };
    } catch (error) {
      if (signal?.aborted) {
        const outcome = isDurationLimit(signal)
          ? CriterionOutcome.STOPPED
          : CriterionOutcome.INTERRUPTED;
        return { type, outcome, expected };
      }
      const timedOut = error.name === 'TimeoutError';
      return {
        type,
        outcome: timedOut ? CriterionOutcome.TIMED_OUT : CriterionOutcome.ERROR,
        expected,
        // Selector-engine errors can echo user-provided attribute values.
        message: timedOut ? 'Criterion deadline exceeded' : 'Could not evaluate criterion'
      };
    }
  }
  if (expect.selector !== undefined)
    checks.push(
      check('visible_selector', redactor.text(expect.selector), async () => {
        const element = await page.waitForSelector(expect.selector, {
          visible: true,
          timeout: timeoutMs,
          signal
        });
        if (element) await element.dispose();
        return true;
      })
    );
  if (expect.response !== undefined)
    checks.push(
      check(
        'network_response',
        {
          urlIncludes: redactor.text(expect.response.urlIncludes),
          ...(expect.response.status === undefined ? {} : { status: expect.response.status })
        },
        () => observation.wait(timeoutMs, signal)
      )
    );
  // Wait concurrently: multiple criteria share one timeout budget, not N budgets.
  return Promise.all(checks);
}

module.exports = { observeResponse, checkCriteria };
