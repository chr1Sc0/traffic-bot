// Scope: generate browser traffic only for authorized labs and consented PoCs.
const { parseArgs } = require('node:util');
const Bot = require('./app');

async function main() {
  const { values } = parseArgs({ options: {
    iterations: { type: 'string' },
    'interval-ms': { type: 'string' },
    'continue-on-error': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }
  } });
  if (values.help) {
    console.log('Usage: npm start -- [--iterations N] [--interval-ms MS] [--continue-on-error]');
    console.log('Each iteration visits every URL sequentially. Use --iterations 0 to repeat until stopped.');
    return;
  }
  const config = { ...require('./config.json') };
  for (const [option, setting] of [['iterations', 'iterations'], ['interval-ms', 'intervalMs']]) {
    if (values[option] !== undefined) {
      if (!/^\d+$/.test(values[option])) throw new Error(`--${option} must be a non-negative integer`);
      config[setting] = Number(values[option]);
    }
  }
  if (values['continue-on-error'] !== undefined) config.continueOnError = values['continue-on-error'];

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
    const bot = new Bot({ config });
    const result = await bot.run({ signal: controller.signal });
    console.log(`Completed ${result.iterations} iteration(s): ${result.succeeded} visit(s) succeeded, ${result.failed} failed${result.interrupted ? ' (interrupted)' : ''}.`);
    process.exitCode = result.failed ? 1 : 0;
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
    if (stoppingSignal) process.exitCode = stoppingSignal === 'SIGINT' ? 130 : 143;
  }
}

main().catch(error => {
  console.error(`Traffic Bot failed: ${error.message}`);
  process.exitCode ||= 1;
});
