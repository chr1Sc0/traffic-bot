// Scope: declarative browser journeys for authorized labs and consented PoCs.
// Runs a visit's steps in order on one page: navigate, click, fill, wait and scroll.
const { setTimeout: sleep } = require('node:timers/promises');
const { scrollPage } = require('./scroll');
const { waitForNetworkIdle, loadOptions } = require('./navigation');
const { isDurationLimit } = require('./scheduling');
const { asError } = require('./errors');
const { StepOutcome, ErrorCategory } = require('./outcomes');

/** A step failed; `category` is its report error category. */
class StepError extends Error {
  constructor(message, category, options) {
    super(message, options);
    this.name = 'StepError';
    this.category = category;
  }
}

const navigates = step => step.action === 'navigate' || step.waitForNavigation === true;

/**
 * The whole step's deadline. Navigation includes the soft network-idle wait after load.
 * A scroll gets its planned pauses on top of stepTimeoutMs, so a long page is not cut off.
 * A fixed wait declares its own length and has none.
 */
function stepDeadline(step, config) {
  if (step.action === 'wait' && step.ms !== undefined) return null;
  if (step.timeoutMs !== undefined) return step.timeoutMs;
  if (navigates(step)) return config.navigationTimeoutMs + config.networkIdleTimeoutMs;
  if (step.action === 'scroll') {
    const pauses =
      (step.maxScrolls ?? config.scrollMaxSteps) * (step.delayMs ?? config.scrollPauseMs);
    return config.stepTimeoutMs + pauses;
  }
  return config.stepTimeoutMs;
}

/** Performs one step. `onNavigation(response, ms)` records each awaited navigation. */
async function perform(page, step, config, signal, onNavigation) {
  signal.throwIfAborted();
  const navigationTimeout = step.timeoutMs ?? config.navigationTimeoutMs;
  const settle = async (response, started) => {
    signal.throwIfAborted();
    onNavigation(response, Math.round(performance.now() - started));
    await waitForNetworkIdle(page, config.networkIdleTimeoutMs, signal);
  };
  switch (step.action) {
    case 'navigate': {
      // A root-relative path resolves against the page the journey is on.
      const url = new URL(step.url, page.url()).href;
      const started = performance.now();
      const response = await page.goto(url, loadOptions(navigationTimeout, signal));
      await settle(response, started);
      return null;
    }
    case 'fill':
      await page
        .locator(step.selector)
        .setTimeout(step.timeoutMs ?? config.stepTimeoutMs)
        .fill(step.value, { signal });
      return null;
    case 'click': {
      const locator = page
        .locator(step.selector)
        .setTimeout(
          step.waitForNavigation ? navigationTimeout : (step.timeoutMs ?? config.stepTimeoutMs)
        );
      if (!step.waitForNavigation) {
        await locator.click({ signal });
        return null;
      }
      // Watch for the navigation first: a fast form submission can finish before click() resolves.
      const started = performance.now();
      const [response] = await Promise.all([
        page.waitForNavigation(loadOptions(navigationTimeout, signal)),
        locator.click({ signal })
      ]);
      await settle(response, started);
      return null;
    }
    case 'wait': {
      if (step.ms !== undefined) {
        await sleep(step.ms, undefined, { signal });
        return null;
      }
      const element = await page.waitForSelector(step.selector, {
        visible: true,
        timeout: step.timeoutMs ?? config.stepTimeoutMs,
        signal
      });
      await element?.dispose();
      return null;
    }
    case 'scroll':
      return {
        scroll: await scrollPage(
          page,
          {
            pauseMs: step.delayMs ?? config.scrollPauseMs,
            maxSteps: step.maxScrolls ?? config.scrollMaxSteps
          },
          signal
        )
      };
    default:
      throw new Error(`Unknown journey action ${step.action}`);
  }
}

/**
 * Runs `steps` in order and pushes one record per started step to `records`. The first
 * failure stops the journey and rejects with a StepError; steps after it are not started.
 * Records never contain selectors or filled values, only the step's index and action.
 */
async function runSteps({ page, steps, config, signal, onNavigation, records, redactor }) {
  for (const [index, step] of steps.entries()) {
    signal?.throwIfAborted();
    const started = performance.now();
    const record = {
      index: index + 1,
      action: step.action,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      outcome: StepOutcome.PASSED,
      error: null
    };
    records.push(record);
    const deadline = new AbortController();
    const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    const timeoutMs = stepDeadline(step, config);
    let timer;
    let onAbort;
    try {
      if (timeoutMs !== null) {
        timer = setTimeout(() => {
          const error = new Error('Journey step deadline exceeded');
          error.name = 'TimeoutError';
          deadline.abort(error);
        }, timeoutMs);
      }
      // Not every Puppeteer call honors a signal, so the race enforces the deadline.
      const cancelled = new Promise((resolve, reject) => {
        onAbort = () => reject(combined.reason);
        combined.addEventListener('abort', onAbort, { once: true });
      });
      const detail = await Promise.race([
        perform(page, step, config, combined, onNavigation),
        cancelled
      ]);
      if (detail) Object.assign(record, detail);
    } catch (caught) {
      const error = asError(caught);
      let category;
      if (signal?.aborted) {
        const planned = isDurationLimit(signal);
        record.outcome = planned ? StepOutcome.STOPPED : StepOutcome.INTERRUPTED;
        category = planned ? ErrorCategory.DURATION_LIMIT : ErrorCategory.INTERRUPTED;
      } else {
        const timedOut = error.name === 'TimeoutError';
        record.outcome = timedOut ? StepOutcome.TIMED_OUT : StepOutcome.ERROR;
        category = timedOut ? ErrorCategory.JOURNEY_STEP_TIMEOUT : ErrorCategory.JOURNEY_STEP_ERROR;
      }
      record.error = { category, message: redactor.text(error.message) };
      // The index and action identify the step without echoing selectors or filled values.
      throw new StepError(
        `Journey step ${index + 1} (${step.action}) failed: ${record.error.message}`,
        category,
        { cause: error }
      );
    } finally {
      clearTimeout(timer);
      combined.removeEventListener('abort', onAbort);
      // Cancel any navigation or locator wait still pending after its paired action failed.
      deadline.abort();
      record.finishedAt = new Date().toISOString();
      record.durationMs = Math.round(performance.now() - started);
    }
  }
}

module.exports = { runSteps, StepError };
