// Scope: generate browser traffic only for authorized labs and consented PoCs.
// The run loop: launch once, visit every URL per iteration, checkpoint the report, and
// close the browser. Configuration is resolved and frozen once, in the constructor.
const { setTimeout: sleep } = require('node:timers/promises');
const { resolveSettings } = require('../config/index');
const { launchBrowser, launchOptions, closeResource } = require('../adapters/browser');
const { visit } = require('./visit');
const {
  redactUrl,
  redactText,
  errorDetails,
  createReport,
  appendVisit,
  writeReport
} = require('../report/reporting');
const { asError, combineErrors, ReportError, VisitError, RunError } = require('./errors');
const {
  VisitOutcome,
  Stage,
  ErrorCategory,
  RunStatus,
  stageErrorCategory,
  runStatus
} = require('./outcomes');

/** Report category for an error that ended the run at `stage`. */
function runErrorCategory(error, stage) {
  if (error instanceof ReportError) return ErrorCategory.REPORT_ERROR;
  if (error instanceof VisitError) return error.category;
  return stageErrorCategory(stage, error);
}

module.exports = class Bot {
  #settingsError;

  /**
   * `config` is a resolved configuration (from loadConfiguration or resolveConfig), used
   * as is, or a partial configuration file object, resolved here. `urls` defaults to the
   * configuration's urlsFile. Both are validated once and deeply frozen; invalid settings
   * reject run() before anything is launched.
   */
  constructor({
    config = require('../config.json'),
    urls,
    launch = launchBrowser,
    logger = console
  } = {}) {
    let settings = {};
    try {
      settings = resolveSettings({ config, urls });
    } catch (error) {
      this.#settingsError = error;
    }
    for (const key of ['config', 'urls'])
      Object.defineProperty(this, key, { value: settings[key], enumerable: true });
    this.launch = launch;
    this.logger = logger;
  }

  #checkSettings() {
    if (this.#settingsError) throw this.#settingsError;
  }

  /** Visits one entry; see core/visit.js. Resolves to `{ result, failure, fatal }`. */
  async visit(browser, entry, signal) {
    this.#checkSettings();
    return visit({ browser, entry, signal, config: this.config, logger: this.logger });
  }

  async run({ signal } = {}) {
    this.#checkSettings();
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
      browser = await this.launch(launchOptions(this.config), this.config.stealth);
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
