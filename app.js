// Scope: generate browser traffic only for authorized labs and consented PoCs.
const { setTimeout: sleep } = require('node:timers/promises');
const { resolveConfig, validateUrls, loadUrls, browserOptions } = require('./configuration');
const { observeResponse, checkCriteria } = require('./criteria');
const { scrollPage } = require('./scroll');
const {
  redactUrl,
  redactText,
  errorDetails,
  createReport,
  appendVisit,
  writeReport
} = require('./reporting');

async function launchBrowser(options, stealth) {
  // Each run gets its own plugin registry, so repeated runs do not accumulate plugins.
  const { addExtra } = require('puppeteer-extra');
  const puppeteer = addExtra(require('puppeteer'));
  if (stealth) puppeteer.use(require('puppeteer-extra-plugin-stealth')());
  return puppeteer.launch(options);
}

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

function asError(value) {
  // AbortSignal.reason and injected dependencies may reject with non-Error values.
  return value instanceof Error ? value : new Error(String(value));
}

function combineErrors(primary, cleanup) {
  const secondary = asError(cleanup);
  return primary === undefined
    ? secondary
    : new AggregateError(
        [asError(primary), secondary],
        `${asError(primary).message}; cleanup failed: ${secondary.message}`
      );
}

class CleanupError extends Error {
  constructor(cause) {
    super(cause.message, { cause });
    this.name = 'CleanupError';
  }
}

async function closeResource(resource, label, timeoutMs) {
  let timer;
  try {
    await Promise.race([
      resource.close(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} cleanup exceeded ${timeoutMs} ms`));
        }, timeoutMs);
      })
    ]);
  } catch (error) {
    // Kill only this run's browser if close stalls or fails; pages have no process.
    try {
      resource.process?.()?.kill('SIGKILL');
    } catch (killError) {
      throw combineErrors(error, killError);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = class Bot {
  constructor({
    config = require('./config.json'),
    urls,
    launch = launchBrowser,
    logger = console
  } = {}) {
    this.config = config;
    this.urls = urls;
    this.launch = launch;
    this.logger = logger;
  }

  async visit(browser, entry, signal) {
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
      outcome: 'error',
      criteria: [],
      error: null
    };
    let page;
    let context;
    let observation;
    let failure;
    let stage = 'page_creation';
    try {
      signal?.throwIfAborted();
      if (this.config.sessionMode === 'isolated') context = await browser.createBrowserContext();
      signal?.throwIfAborted();
      page = await (context ?? browser).newPage();
      signal?.throwIfAborted();
      observation = observeResponse(page, expect?.response);
      if (this.config.logging) this.logger.log(`Opening URL ${redactUrl(url)}`);
      stage = 'navigation';
      const navigationStarted = performance.now();
      // The load event is the hard condition. Pages with polling or streaming may never go
      // idle, so network idle is only a bounded soft wait that never fails the visit.
      const response = await page.goto(url, {
        waitUntil: 'load',
        timeout: this.config.navigationTimeoutMs
      });
      result.navigationCompleted = true;
      result.navigationMs = Math.round(performance.now() - navigationStarted);
      result.httpStatus = response?.status() ?? null;
      result.networkIdle = await waitForNetworkIdle(page, this.config.networkIdleTimeoutMs, signal);
      stage = 'interaction';
      // Step through the page so lazy content and scroll-depth analytics can fire.
      result.scroll = await scrollPage(
        page,
        { pauseMs: this.config.scrollPauseMs, maxSteps: this.config.scrollMaxSteps },
        signal
      );
      await sleep(this.config.waitTime, undefined, { signal });
      if (expect) {
        stage = 'criteria';
        result.criteria = await checkCriteria(
          page,
          expect,
          result.httpStatus,
          observation,
          this.config.criteriaTimeoutMs,
          signal
        );
        signal?.throwIfAborted();
        const unsuccessful = result.criteria.find(check => check.outcome !== 'passed');
        if (unsuccessful) {
          const error = new Error('Success criteria were not satisfied');
          error.category =
            unsuccessful.outcome === 'timed_out'
              ? 'criteria_timeout'
              : unsuccessful.outcome === 'failed'
                ? 'criteria_mismatch'
                : 'criteria_error';
          throw error;
        }
      }
      result.outcome = expect ? 'criteria_satisfied' : 'navigation_completed';
    } catch (error) {
      failure = asError(error);
    } finally {
      observation?.close();
      if (page) {
        try {
          result.finalUrl = redactUrl(page.url?.() || url);
        } catch {
          result.finalUrl = null;
        }
      }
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
          await closeResource(resource, label, this.config.shutdownTimeoutMs);
        } catch (error) {
          if (!signal?.aborted) failure = new CleanupError(combineErrors(failure, error));
        }
      }
    }
    result.finishedAt = new Date().toISOString();
    result.durationMs = Math.round(performance.now() - started);
    if (failure) {
      const category =
        failure instanceof CleanupError
          ? 'cleanup_error'
          : signal?.aborted
            ? 'interrupted'
            : (failure.category ??
              (stage === 'navigation' && failure.name === 'TimeoutError'
                ? 'navigation_timeout'
                : `${stage}_error`));
      result.outcome =
        category === 'interrupted'
          ? 'interrupted'
          : category === 'criteria_timeout'
            ? 'criteria_timeout'
            : category === 'criteria_mismatch'
              ? 'criteria_failed'
              : 'error';
      result.error = errorDetails(failure, category);
      failure.visit = result;
      throw failure;
    }
    return result;
  }

  async run({ signal } = {}) {
    this.config = resolveConfig({ file: this.config });
    this.urls = this.urls === undefined ? loadUrls(this.config.urlsFile) : validateUrls(this.urls);
    const {
      iterations,
      intervalMs,
      continueOnError,
      shutdownTimeoutMs,
      reportFile,
      reportMaxVisits
    } = this.config;
    const report = createReport(this.config);
    const summary = report.summary;
    const started = performance.now();
    let browser;
    let closing;
    let failure;
    let stage = 'browser_launch';
    const close = () => (closing ??= closeResource(browser, 'Browser', shutdownTimeoutMs));
    const interrupt = () => {
      void close().catch(() => {});
    };
    const checkpoint = async () => {
      report.durationMs = Math.round(performance.now() - started);
      if (reportFile === null) return;
      try {
        await writeReport(reportFile, report);
      } catch (error) {
        error.category = 'report_error';
        throw error;
      }
    };
    try {
      // Fail an unwritable report before generating traffic; also leave an initial checkpoint.
      await checkpoint();
      signal?.throwIfAborted();
      if (this.config.logging) this.logger.log('Puppeteer starting');
      browser = await this.launch(browserOptions(this.config), this.config.stealth);
      signal?.addEventListener('abort', interrupt, { once: true });
      signal?.throwIfAborted();
      report.runtime.browserVersion = browser.version ? redactText(await browser.version()) : null;
      for (let iteration = 0; iterations === 0 || iteration < iterations; iteration++) {
        for (const [index, entry] of this.urls.entries()) {
          signal?.throwIfAborted();
          stage = 'visit';
          let result;
          let visitFailure;
          try {
            result = await this.visit(browser, entry, signal);
          } catch (cause) {
            result = cause.visit;
            visitFailure = cause;
          }
          if (result) {
            appendVisit(
              report,
              { iteration: iteration + 1, index: index + 1, ...result },
              reportMaxVisits
            );
            if (result.navigationCompleted) summary.navigationCompleted++;
            if (result.outcome === 'criteria_satisfied') summary.criteriaSatisfied++;
          }
          if (visitFailure) {
            if (!signal?.aborted || visitFailure instanceof CleanupError) {
              summary.failed++;
              const url = typeof entry === 'string' ? entry : entry.url;
              failure = new Error(
                `Visit failed for ${redactUrl(url)}: ${redactText(visitFailure.message)}`,
                { cause: visitFailure }
              );
              failure.category = result?.error.category ?? 'visit_error';
              if (!continueOnError || visitFailure instanceof CleanupError) throw failure;
              this.logger.error(failure.message);
              failure = undefined;
            }
          } else if (!signal?.aborted) summary.succeeded++;
          await checkpoint();
          signal?.throwIfAborted();
        }
        summary.iterations++;
        if (iterations === 0 || iteration + 1 < iterations)
          await sleep(intervalMs, undefined, { signal });
      }
    } catch (caught) {
      const error = asError(caught);
      if (
        !signal?.aborted ||
        ['report_error', 'cleanup_error'].includes(error.category) ||
        error instanceof CleanupError
      ) {
        failure = error;
        report.errors.push(errorDetails(error, error.category ?? `${stage}_error`));
      }
    } finally {
      signal?.removeEventListener('abort', interrupt);
      if (browser) {
        try {
          await close();
        } catch (error) {
          failure = combineErrors(failure, error);
          report.errors.push(errorDetails(error, 'cleanup_error'));
        }
      }
      summary.interrupted = Boolean(signal?.aborted);
      report.finishedAt = new Date().toISOString();
      report.status = failure
        ? 'failed'
        : summary.interrupted
          ? 'interrupted'
          : summary.failed
            ? 'failed'
            : 'completed';
      try {
        await checkpoint();
      } catch (error) {
        failure = combineErrors(failure, error);
        report.errors.push(errorDetails(error, 'report_error'));
        report.status = 'failed';
      }
    }
    if (failure) {
      failure.report = report;
      throw failure;
    }
    return report;
  }
};
