// Scope: generate browser traffic only for authorized labs and consented PoCs.
// One visit: page/context creation, navigation, a soft network-idle wait, then either the
// default scroll or the entry's journey steps, dwell time, success criteria, cleanup, and
// classification into a report record.
const { setTimeout: sleep } = require('node:timers/promises');
const { closeResource } = require('../adapters/browser');
const { observeResponse, checkCriteria } = require('./criteria');
const { scrollPage } = require('./scroll');
const { runSteps } = require('./journeys');
const { waitForNetworkIdle, loadOptions } = require('./navigation');
const { isDurationLimit } = require('./scheduling');
const { installGuard } = require('./guard');
const { createRedactor, errorDetails } = require('../report/reporting');
const { asError, combineErrors, CleanupError } = require('./errors');
const { VisitOutcome, Stage, classifyVisit } = require('./outcomes');

const plainRedactor = createRedactor();

/**
 * Close the browser's unused about:blank startup tabs once the first visit's page is open,
 * so a visible browser keeps a window. Tabs with content are left alone.
 */
async function closeStartupPages(startupPages, timeoutMs, signal) {
  for (const startupPage of startupPages.splice(0)) {
    if (startupPage.isClosed() || startupPage.url() !== 'about:blank') continue;
    try {
      await closeResource(startupPage, 'Startup page', timeoutMs);
    } catch (error) {
      signal?.throwIfAborted();
      throw new CleanupError(asError(error));
    }
  }
}

/**
 * Close the visit's page, then its isolated context. Resolves to the visit's failure,
 * wrapped in a CleanupError if a close failed.
 */
async function closeVisit({ page, context }, failure, timeoutMs, signal) {
  // Isolated contexts own their cookies/cache and must be released even if page close fails.
  for (const [resource, label] of [
    [page, 'Page'],
    [context, 'Browser context']
  ]) {
    // On interruption the run owns browser.close(), which closes every page/context.
    // Avoid competing Target.closeTarget calls against a browser already shutting down.
    if (signal?.aborted) break;
    if (!resource) continue;
    try {
      await closeResource(resource, label, timeoutMs);
    } catch (error) {
      // A page whose target is already gone (the tab crashed or the site closed it) is
      // closed; the visit's own error already says what went wrong.
      if (resource === page && page.isClosed?.()) continue;
      if (!signal?.aborted) failure = new CleanupError(combineErrors(failure, error));
    }
  }
  return failure;
}

/**
 * Visits one entry and resolves to `{ result, failure, fatal }`; it does not throw for a
 * failed visit. `result` is the report record (`result.error` is null on success),
 * `failure` is the thrown error behind it if any (kept for error causes, never reported),
 * and `fatal` is true when cleanup failed, which must stop the run.
 */
async function visit({
  browser,
  entry,
  signal,
  config,
  logger,
  redactor = plainRedactor,
  startupPages = [],
  guardOptions = {}
}) {
  const { url, name, steps, expect } = typeof entry === 'string' ? { url: entry } : entry;
  const started = performance.now();
  const result = {
    url: redactor.url(url),
    ...(name === undefined ? {} : { name: redactor.text(name) }),
    finalUrl: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    navigationMs: null,
    httpStatus: null,
    navigationCompleted: false,
    navigationCount: 0,
    networkIdle: null,
    scroll: null,
    outcome: VisitOutcome.ERROR,
    ...(steps === undefined ? {} : { steps: [] }),
    criteria: [],
    error: null
  };
  // Every awaited navigation, the first and any a journey makes. The last one sets the status.
  const noteNavigation = (response, elapsedMs) => {
    result.navigationCompleted = true;
    result.navigationCount++;
    result.navigationMs = (result.navigationMs ?? 0) + elapsedMs;
    // A same-document navigation has no response and keeps the last HTTP status.
    if (response) result.httpStatus = response.status();
  };
  const resources = {};
  let observation;
  let guard;
  let failure;
  let stage = Stage.PAGE_CREATION;
  // Whether the run was already stopped when this visit failed. A stop that only arrives
  // during cleanup must not turn an earlier real failure into an interruption.
  let stoppedAtFailure = false;
  try {
    signal?.throwIfAborted();
    if (config.sessionMode === 'isolated') resources.context = await browser.createBrowserContext();
    signal?.throwIfAborted();
    const page = (resources.page = await (resources.context ?? browser).newPage());
    signal?.throwIfAborted();
    await closeStartupPages(startupPages, config.shutdownTimeoutMs, signal);
    if (!config.headless) await page.bringToFront?.();
    signal?.throwIfAborted();
    // Before the first navigation, so the initial request is checked and marked too.
    guard = await installGuard(page, config, guardOptions);
    signal?.throwIfAborted();
    observation = observeResponse(page, expect?.response, redactor);
    if (config.logging) logger.log(`Opening URL ${redactor.url(url)}`);
    stage = Stage.NAVIGATION;
    const navigationStarted = performance.now();
    const response = await page.goto(url, loadOptions(config.navigationTimeoutMs));
    noteNavigation(response, Math.round(performance.now() - navigationStarted));
    result.networkIdle = await waitForNetworkIdle(page, config.networkIdleTimeoutMs, signal);
    if (steps) {
      // A journey replaces the default scroll; it can include its own scroll steps.
      stage = Stage.JOURNEY;
      await runSteps({
        page,
        steps,
        config,
        signal,
        onNavigation: noteNavigation,
        records: result.steps,
        redactor
      });
    } else {
      stage = Stage.INTERACTION;
      // Step through the page so lazy content and scroll-depth analytics can fire.
      result.scroll = await scrollPage(
        page,
        { pauseMs: config.scrollPauseMs, maxSteps: config.scrollMaxSteps },
        signal
      );
    }
    // A script or redirect can try to leave allowedHosts without an awaited navigation.
    if (guard.violation) throw guard.violation;
    await sleep(config.waitTime, undefined, { signal });
    if (guard.violation) throw guard.violation;
    if (expect) {
      stage = Stage.CRITERIA;
      result.criteria = await checkCriteria(
        page,
        expect,
        result.httpStatus,
        observation,
        config.criteriaTimeoutMs,
        signal,
        redactor
      );
      signal?.throwIfAborted();
    }
  } catch (error) {
    // A blocked navigation surfaces as a browser error; report the reason instead.
    failure = guard?.violation ?? asError(error);
    stoppedAtFailure = Boolean(signal?.aborted);
  } finally {
    observation?.close();
    if (resources.page) {
      try {
        result.finalUrl = redactor.url(resources.page.url?.() || url);
      } catch {
        result.finalUrl = null;
      }
    }
    failure = await closeVisit(resources, failure, config.shutdownTimeoutMs, signal);
  }
  result.finishedAt = new Date().toISOString();
  result.durationMs = Math.round(performance.now() - started);
  const { outcome, category } = classifyVisit({
    stage,
    failure,
    criteria: result.criteria,
    journey: steps !== undefined,
    aborted: stoppedAtFailure,
    durationLimit: isDurationLimit(signal)
  });
  result.outcome = outcome;
  if (category) {
    // A planned stop reports its own reason, not the browser error it caused.
    const cause = outcome === VisitOutcome.DURATION_LIMIT ? signal.reason : failure;
    result.error = errorDetails(
      cause ?? 'Success criteria were not satisfied',
      category,
      redactor.text
    );
  }
  return { result, failure, fatal: failure instanceof CleanupError };
}

module.exports = { visit, waitForNetworkIdle };
