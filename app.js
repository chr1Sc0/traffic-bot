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
const { CleanupError, ReportError, VisitError, RunError } = require('./errors');
const {
  VisitOutcome,
  Stage,
  ErrorCategory,
  RunStatus,
  stageErrorCategory,
  classifyVisit,
  runStatus
} = require('./outcomes');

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

/** Report category for an error that ended the run at `stage`. */
function runErrorCategory(error, stage) {
  if (error instanceof ReportError) return ErrorCategory.REPORT_ERROR;
  if (error instanceof VisitError) return error.category;
  return stageErrorCategory(stage, error);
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

  /**
   * Visits one entry and resolves to `{ result, failure, fatal }`; it does not throw for a
   * failed visit. `result` is the report record (`result.error` is null on success),
   * `failure` is the thrown error behind it if any (kept for error causes, never reported),
   * and `fatal` is true when cleanup failed, which must stop the run.
   */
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
      outcome: VisitOutcome.ERROR,
      criteria: [],
      error: null
    };
    let page;
    let context;
    let observation;
    let failure;
    let stage = Stage.PAGE_CREATION;
    try {
      signal?.throwIfAborted();
      if (this.config.sessionMode === 'isolated') context = await browser.createBrowserContext();
      signal?.throwIfAborted();
      page = await (context ?? browser).newPage();
      signal?.throwIfAborted();
      observation = observeResponse(page, expect?.response);
      if (this.config.logging) this.logger.log(`Opening URL ${redactUrl(url)}`);
      stage = Stage.NAVIGATION;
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
      stage = Stage.INTERACTION;
      // Step through the page so lazy content and scroll-depth analytics can fire.
      result.scroll = await scrollPage(
        page,
        { pauseMs: this.config.scrollPauseMs, maxSteps: this.config.scrollMaxSteps },
        signal
      );
      await sleep(this.config.waitTime, undefined, { signal });
      if (expect) {
        stage = Stage.CRITERIA;
        result.criteria = await checkCriteria(
          page,
          expect,
          result.httpStatus,
          observation,
          this.config.criteriaTimeoutMs,
          signal
        );
        signal?.throwIfAborted();
      }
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
    let stage = Stage.BROWSER_LAUNCH;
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
        throw new ReportError(asError(error));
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
          stage = Stage.VISIT;
          const visit = await this.visit(browser, entry, signal);
          const { result } = visit;
          appendVisit(
            report,
            { iteration: iteration + 1, index: index + 1, ...result },
            reportMaxVisits
          );
          if (result.navigationCompleted) summary.navigationCompleted++;
          if (result.outcome === VisitOutcome.CRITERIA_SATISFIED) summary.criteriaSatisfied++;
          if (result.error === null) {
            if (!signal?.aborted) summary.succeeded++;
          } else if (visit.fatal || !signal?.aborted) {
            // An interrupted visit is not a failure, but a cleanup failure always is.
            summary.failed++;
            const url = typeof entry === 'string' ? entry : entry.url;
            const error = new VisitError(redactUrl(url), result.error, { cause: visit.failure });
            if (visit.fatal || !continueOnError) throw error;
            this.logger.error(error.message);
          }
          await checkpoint();
          signal?.throwIfAborted();
        }
        summary.iterations++;
        if (iterations === 0 || iteration + 1 < iterations)
          await sleep(intervalMs, undefined, { signal });
      }
    } catch (caught) {
      const error = asError(caught);
      const category = runErrorCategory(error, stage);
      // Interruption is not a failure, but report and cleanup failures still are.
      if (
        !signal?.aborted ||
        category === ErrorCategory.REPORT_ERROR ||
        category === ErrorCategory.CLEANUP_ERROR
      ) {
        failure = error;
        report.errors.push(errorDetails(error, category));
      }
    } finally {
      signal?.removeEventListener('abort', interrupt);
      if (browser) {
        try {
          await close();
        } catch (error) {
          failure = combineErrors(failure, error);
          report.errors.push(errorDetails(error, ErrorCategory.CLEANUP_ERROR));
        }
      }
      summary.interrupted = Boolean(signal?.aborted);
      report.finishedAt = new Date().toISOString();
      report.status = runStatus({
        fatal: Boolean(failure),
        interrupted: summary.interrupted,
        failedVisits: summary.failed
      });
      try {
        await checkpoint();
      } catch (error) {
        failure = combineErrors(failure, error);
        report.errors.push(errorDetails(error, ErrorCategory.REPORT_ERROR));
        report.status = RunStatus.FAILED;
      }
    }
    if (failure) throw new RunError(failure, report);
    return report;
  }
};
