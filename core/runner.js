// Scope: generate browser traffic only for authorized labs and consented PoCs.
// The run loop: wait for the scheduled start, launch once, visit every URL per iteration
// with pacing between visits, checkpoint the report, and close the browser. The run ends
// after the iterations, at the end of its duration, on a signal, or on a fatal error.
// Configuration is resolved and frozen once, in the constructor.
const { resolveSettings, resolveJourneyInputs } = require('../config/index');
const { launchBrowser, launchOptions, closeResource } = require('../adapters/browser');
const { visit } = require('./visit');
const { createSchedule } = require('./scheduling');
const { createPacer } = require('./pacing');
const {
  errorDetails,
  createRedactor,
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
  CANCELLED_CATEGORIES,
  stageErrorCategory,
  runStatus,
  stopReason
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
  /**
   * `env` supplies the values of journey fill steps written as {"env": "NAME"}; they are
   * read once per run.
   */
  constructor({
    config = require('../config.json'),
    urls,
    launch = launchBrowser,
    logger = console,
    env = process.env,
    random = Math.random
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
    this.env = env;
    this.random = random;
    this.redactor = createRedactor();
    // Set by run(): the run id and browser User-Agent the navigation guard uses.
    this.guardOptions = {};
  }

  #checkSettings() {
    if (this.#settingsError) throw this.#settingsError;
  }

  /**
   * Visits one entry; see core/visit.js. Resolves to `{ result, failure, fatal }`.
   * `startupPages` are the browser's launch-time tabs, closed once the first page is open.
   */
  async visit(browser, entry, signal, startupPages = []) {
    this.#checkSettings();
    return visit({
      browser,
      entry,
      signal,
      config: this.config,
      logger: this.logger,
      redactor: this.redactor,
      startupPages,
      guardOptions: this.guardOptions
    });
  }

  async run({ signal: externalSignal } = {}) {
    this.#checkSettings();
    // Resolve journey inputs before anything else, so a missing variable launches nothing.
    const journeys = resolveJourneyInputs(this.urls, this.env);
    this.redactor = createRedactor(journeys.secretValues);
    const redact = this.redactor.text;
    const {
      iterations,
      intervalMs,
      visitIntervalMs,
      continueOnError,
      shutdownTimeoutMs,
      reportFile,
      reportMaxVisits
    } = this.config;
    const report = createReport(this.config);
    const summary = report.summary;
    const schedule = createSchedule(this.config, externalSignal, report.schedule);
    // The run's own signal: aborted by externalSignal or when the duration ends.
    const { signal } = schedule;
    const started = performance.now();
    const pacer = createPacer({
      maxVisitsPerHour: this.config.maxVisitsPerHour,
      visitIntervalMs,
      random: this.random
    });
    let browser;
    let closing;
    let failure;
    let stage = Stage.SCHEDULE;
    let visited = false;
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
      if (this.config.logging && this.config.startAt !== null)
        this.logger.log(`Scheduled start: ${this.config.startAt}`);
      await schedule.waitForStart();
      schedule.start();
      await checkpoint();
      signal.throwIfAborted();
      stage = Stage.BROWSER_LAUNCH;
      if (this.config.logging) this.logger.log('Puppeteer starting');
      browser = await this.launch(launchOptions(this.config), this.config.stealth);
      signal.addEventListener('abort', interrupt, { once: true });
      signal.throwIfAborted();
      report.runtime.browserVersion = browser.version ? redact(await browser.version()) : null;
      // The fallback base for the User-Agent suffix, without the headless marker.
      const userAgent =
        this.config.userAgentSuffix !== null && browser.userAgent
          ? (await browser.userAgent()).replace('HeadlessChrome/', 'Chrome/')
          : null;
      this.guardOptions = { runId: report.runId, userAgent };
      // Only launch-time tabs: a tab a journey opens is never closed as a startup tab.
      const startupPages = browser.pages ? await browser.pages() : [];
      for (let iteration = 0; iterations === 0 || iteration < iterations; iteration++) {
        for (const [index, entry] of journeys.entries.entries()) {
          // Pacing goes between visits, across passes too, never before the first one.
          if (visited) await schedule.pause(pacer.delay());
          signal.throwIfAborted();
          pacer.started();
          visited = true;
          stage = Stage.VISIT;
          const visit = await this.visit(browser, entry, signal, startupPages);
          const { result } = visit;
          appendVisit(
            report,
            { iteration: iteration + 1, index: index + 1, ...result },
            reportMaxVisits
          );
          summary.navigationCompleted += result.navigationCount;
          if (result.outcome === VisitOutcome.CRITERIA_SATISFIED) summary.criteriaSatisfied++;
          if (result.error === null) summary.succeeded++;
          else if (visit.fatal || !CANCELLED_CATEGORIES.includes(result.error.category)) {
            // A stopped visit is not a failure, but a cleanup failure always is.
            summary.failed++;
            const url = typeof entry === 'string' ? entry : entry.url;
            const error = new VisitError(this.redactor.url(url), result.error, {
              cause: visit.failure
            });
            if (visit.fatal || !continueOnError) throw error;
            this.logger.error(error.message);
          }
          await checkpoint();
          signal.throwIfAborted();
        }
        summary.iterations++;
        if (iterations === 0 || iteration + 1 < iterations) await schedule.pause(intervalMs);
      }
    } catch (caught) {
      const error = asError(caught);
      const category = runErrorCategory(error, stage);
      // A signal or the end of the duration is not a failure. Report and cleanup failures
      // still are, and so is a visit that failed for a real reason before the stop arrived.
      const failedAnyway =
        error instanceof ReportError ||
        category === ErrorCategory.CLEANUP_ERROR ||
        (error instanceof VisitError && !CANCELLED_CATEGORIES.includes(category));
      if (!signal.aborted || failedAnyway) {
        failure = error;
        report.errors.push(errorDetails(error, category, redact));
      }
    } finally {
      // Cleanup and the final report get their own deadlines, not what is left of the duration.
      schedule.stopDuration();
      signal.removeEventListener('abort', interrupt);
      if (browser) {
        try {
          await close();
        } catch (error) {
          failure = combineErrors(failure, error);
          report.errors.push(errorDetails(error, ErrorCategory.CLEANUP_ERROR, redact));
        }
      }
      summary.durationReached = schedule.expired;
      summary.interrupted = signal.aborted && !schedule.expired;
      report.finishedAt = new Date().toISOString();
      report.status = runStatus({
        fatal: Boolean(failure),
        interrupted: summary.interrupted,
        failedVisits: summary.failed
      });
      report.schedule.stopReason = stopReason({
        fatal: Boolean(failure),
        durationReached: summary.durationReached,
        interrupted: summary.interrupted
      });
      try {
        await checkpoint();
      } catch (error) {
        failure = combineErrors(failure, error);
        report.errors.push(errorDetails(error, ErrorCategory.REPORT_ERROR, redact));
        report.status = RunStatus.FAILED;
        report.schedule.stopReason = stopReason({ fatal: true });
      }
      schedule.dispose();
    }
    if (failure) throw new RunError(failure, report, redact);
    return report;
  }
};
