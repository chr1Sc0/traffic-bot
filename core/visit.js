// Scope: generate browser traffic only for authorized labs and consented PoCs.
// One visit: page/context creation, navigation, a soft network-idle wait, scrolling,
// dwell time, success criteria, cleanup, and classification into a report record.
const { setTimeout: sleep } = require('node:timers/promises');
const { closeResource } = require('../adapters/browser');
const { observeResponse, checkCriteria } = require('./criteria');
const { scrollPage } = require('./scroll');
const { redactUrl, errorDetails } = require('../report/reporting');
const { asError, combineErrors, CleanupError } = require('./errors');
const { VisitOutcome, Stage, classifyVisit } = require('./outcomes');

/** Resolves true once at most 2 connections stay open for 500 ms, false at the deadline. */
async function waitForNetworkIdle(page, timeoutMs, signal) {
  if (timeoutMs === 0) return null;
  try {
    await page.waitForNetworkIdle({ idleTime: 500, concurrency: 2, timeout: timeoutMs, signal });
    return true;
  } catch (error) {
    if (signal?.aborted || error?.name !== 'TimeoutError') throw error;
    return false;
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
async function visit({ browser, entry, signal, config, logger }) {
  const { url, expect } = typeof entry === 'string' ? { url: entry } : entry;
  const started = performance.now();
  const result = {
    url: redactUrl(url),
    finalUrl: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    navigationMs: null,
    httpStatus: null,
    navigationCompleted: false,
    networkIdle: null,
    scroll: null,
    outcome: VisitOutcome.ERROR,
    criteria: [],
    error: null
  };
  const resources = {};
  let observation;
  let failure;
  let stage = Stage.PAGE_CREATION;
  try {
    signal?.throwIfAborted();
    if (config.sessionMode === 'isolated') resources.context = await browser.createBrowserContext();
    signal?.throwIfAborted();
    const page = (resources.page = await (resources.context ?? browser).newPage());
    signal?.throwIfAborted();
    observation = observeResponse(page, expect?.response);
    if (config.logging) logger.log(`Opening URL ${redactUrl(url)}`);
    stage = Stage.NAVIGATION;
    const navigationStarted = performance.now();
    // The load event is the hard condition. Pages with polling or streaming may never go
    // idle, so network idle is only a bounded soft wait that never fails the visit.
    const response = await page.goto(url, {
      waitUntil: 'load',
      timeout: config.navigationTimeoutMs
    });
    result.navigationCompleted = true;
    result.navigationMs = Math.round(performance.now() - navigationStarted);
    result.httpStatus = response?.status() ?? null;
    result.networkIdle = await waitForNetworkIdle(page, config.networkIdleTimeoutMs, signal);
    stage = Stage.INTERACTION;
    // Step through the page so lazy content and scroll-depth analytics can fire.
    result.scroll = await scrollPage(
      page,
      { pauseMs: config.scrollPauseMs, maxSteps: config.scrollMaxSteps },
      signal
    );
    await sleep(config.waitTime, undefined, { signal });
    if (expect) {
      stage = Stage.CRITERIA;
      result.criteria = await checkCriteria(
        page,
        expect,
        result.httpStatus,
        observation,
        config.criteriaTimeoutMs,
        signal
      );
      signal?.throwIfAborted();
    }
  } catch (error) {
    failure = asError(error);
  } finally {
    observation?.close();
    if (resources.page) {
      try {
        result.finalUrl = redactUrl(resources.page.url?.() || url);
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
    aborted: Boolean(signal?.aborted)
  });
  result.outcome = outcome;
  if (category)
    result.error = errorDetails(failure ?? 'Success criteria were not satisfied', category);
  return { result, failure, fatal: failure instanceof CleanupError };
}

module.exports = { visit, waitForNetworkIdle };
