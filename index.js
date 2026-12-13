// Scope: generate browser traffic only for authorized labs and consented PoCs.
const { loadConfiguration, helpText } = require('./configuration');
const Bot = require('./app');
const { redactText } = require('./reporting');

function printSummary(report) {
  const result = report.summary;
  console.log(`Completed ${result.iterations} iteration(s): ${result.succeeded} visit(s) succeeded, ${result.failed} failed${result.interrupted ? ' (interrupted)' : ''}.`);
  console.log(`Evidence: ${result.navigationCompleted} navigation(s) completed; ${result.criteriaSatisfied} visit(s) satisfied explicit criteria.`);
  if (report.omittedVisits) console.log(`Retained ${report.visits.length} visit details; ${report.omittedVisits} older details omitted.`);
}

async function main() {
  const settings = loadConfiguration();
  if (settings.help) {
    console.log(helpText());
    return;
  }
  const { config, urls } = settings;
  if (settings.legacy) console.error('Legacy browserOptions profiles detected; migrate to the flat settings shown in README.md.');
  if (settings.validate) {
    console.log(`Configuration valid: ${urls.length} URL(s); ${config.headless ? 'headless' : 'visible'} browser; ${config.executablePath === null ? 'managed Chrome' : 'custom browser'}. No browser launched.`);
    return;
  }

  const controller = new AbortController();
  let stoppingSignal;
  const stop = signal => {
    if (controller.signal.aborted) return;
    stoppingSignal = signal;
    console.error(`Received ${signal}; stopping and closing the browser.`);
    controller.abort();
  };
  const onInterrupt = () => stop('SIGINT');
  const onTerminate = () => stop('SIGTERM');
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  try {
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
    if (stoppingSignal) process.exitCode = stoppingSignal === 'SIGINT' ? 130 : 143;
  }
}

main().catch(error => {
  console.error(`Traffic Bot failed: ${redactText(error.message)}`);
  process.exitCode ||= 1;
});
