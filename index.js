#!/usr/bin/env node
// Scope: generate browser traffic only for authorized labs and consented PoCs.
// config/index, not ./config: a bare ./config would load config.json.
const { loadConfiguration, helpText } = require('./config/index');
const Bot = require('./core/runner');
const { redactText } = require('./report/reporting');

function printSummary(report) {
  const result = report.summary;
  console.log(
    `Completed ${result.iterations} iteration(s): ${result.succeeded} visit(s) succeeded, ${result.failed} failed${result.interrupted ? ' (interrupted)' : ''}.`
  );
  console.log(
    `Evidence: ${result.navigationCompleted} navigation(s) completed; ${result.criteriaSatisfied} visit(s) satisfied explicit criteria.`
  );
  if (result.durationReached)
    console.log('Configured run duration reached; the partial visit was kept in the report.');
  if (report.omittedVisits)
    console.log(
      `Retained ${report.visits.length} visit details; ${report.omittedVisits} older details omitted.`
    );
}

async function main() {
  const settings = loadConfiguration();
  if (settings.help) {
    console.log(helpText());
    return;
  }
  const { config, urls } = settings;
  if (settings.validate) {
    console.log(
      `Configuration valid: ${urls.length} URL(s); ${config.headless ? 'headless' : 'visible'} browser; ${config.executablePath === null ? 'managed Chrome' : 'custom browser'}. No browser launched.`
    );
    return;
  }

  const controller = new AbortController();
  let stoppingSignal;
  const stop = signal => {
    if (controller.signal.aborted) {
      // A second signal means the user does not want to wait for cleanup.
      console.error(`Received ${signal} again; exiting now without finishing cleanup.`);
      process.exit(signal === 'SIGINT' ? 130 : 143);
    }
    stoppingSignal = signal;
    console.error(`Received ${signal}; stopping and closing the browser.`);
    controller.abort();
  };
  const onInterrupt = () => stop('SIGINT');
  const onTerminate = () => stop('SIGTERM');
  // puppeteer-extra plugins set up each new page without awaiting it. If the browser closes
  // during that setup, their CDP calls reject with TargetCloseError and nobody handles it.
  // Ignore only that case, only after a stop was requested; anything else still crashes.
  const onUnhandledRejection = reason => {
    if (controller.signal.aborted && reason?.name === 'TargetCloseError') return;
    throw reason;
  };
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  process.on('unhandledRejection', onUnhandledRejection);
  try {
    // Already resolved and frozen by loadConfiguration; the runner uses them as they are.
    const bot = new Bot({ config, urls });
    const result = await bot.run({ signal: controller.signal });
    printSummary(result);
    process.exitCode = result.summary.failed ? 1 : 0;
  } catch (error) {
    if (error.report) printSummary(error.report);
    throw error;
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
    // Late plugin rejections can still arrive while the process drains after a stop.
    if (!stoppingSignal) process.off('unhandledRejection', onUnhandledRejection);
    if (stoppingSignal) process.exitCode = stoppingSignal === 'SIGINT' ? 130 : 143;
  }
}

main().catch(error => {
  console.error(`Traffic Bot failed: ${redactText(error.message)}`);
  process.exitCode ||= 1;
});
