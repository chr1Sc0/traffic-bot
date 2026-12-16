// Scope: run the bot container for one batch, with the same limits as compose.yaml.
const { spawn } = require('node:child_process');

const CONTAINER = 'traffic-bot-batch';
/** Seconds the bot gets to finish its visit and write its report after SIGTERM. */
const STOP_GRACE_SECONDS = 45;

/** The docker run arguments for one batch. Inputs are read-only; only /reports is writable. */
function runArguments({ image, batchDir, reportsDir, user = '1000:1000' }) {
  return [
    'run',
    '--rm',
    '--name',
    CONTAINER,
    '--pull',
    'never',
    '--read-only',
    '--tmpfs',
    '/tmp:size=1g,mode=1777',
    '--shm-size',
    '1g',
    // Chrome sandboxing stays on; this follows Puppeteer's Docker guidance, as compose.yaml does.
    '--cap-add',
    'SYS_ADMIN',
    '--user',
    user,
    '--memory',
    '1536m',
    '--pids-limit',
    '1024',
    '--stop-timeout',
    String(STOP_GRACE_SECONDS),
    '--mount',
    `type=bind,source=${batchDir}/config.json,target=/config/config.json,readonly`,
    '--mount',
    `type=bind,source=${batchDir}/data.json,target=/config/data.json,readonly`,
    '--mount',
    `type=bind,source=${reportsDir},target=/reports`,
    '--env',
    'TRAFFIC_BOT_URLS_FILE=/config/data.json',
    '--env',
    'TRAFFIC_BOT_REPORT_FILE=/reports/run.json',
    image,
    '--config',
    '/config/config.json'
  ];
}

function docker(args, { logger } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => {
      output += chunk;
    });
    child.stderr.on('data', chunk => {
      output += chunk;
    });
    child.once('error', reject);
    child.once('exit', code => {
      if (logger && output.trim()) logger.log(output.trim().slice(-4000));
      resolve({ code, output });
    });
  });
}

/** The real Docker runtime; tests pass a fake with the same shape. */
function createDocker({ logger = console } = {}) {
  return {
    /** Pull the image by digest; resolves true if it is available locally afterwards. */
    async pull(image) {
      return (await docker(['pull', '--quiet', image], { logger })).code === 0;
    },
    /** Start a batch. `done` resolves to the container's exit code. */
    run(spec) {
      return { done: docker(runArguments(spec), { logger }).then(result => result.code) };
    },
    /** SIGTERM, then SIGKILL after the grace period. */
    async stop() {
      await docker(['stop', '--time', String(STOP_GRACE_SECONDS), CONTAINER]);
    },
    /** Remove a container left over from a crash or reboot. */
    async removeStale() {
      await docker(['rm', '--force', CONTAINER]);
    }
  };
}

module.exports = { CONTAINER, STOP_GRACE_SECONDS, runArguments, createDocker };
