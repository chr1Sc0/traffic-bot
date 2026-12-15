// Scope: configuration for authorized lab traffic and customer-consented PoCs.
// The settings catalog: one place for defaults, value validation, and CLI help.
const path = require('node:path');

/** Repository root: default config.json and data.json live here. */
const ROOT = path.join(__dirname, '..');
const MAX_DELAY = 2147483647;
// One catalog keeps defaults, parsing, validation, and CLI help consistent.
const SETTINGS = {
  iterations: {
    flag: 'iterations',
    type: 'integer',
    default: 1,
    max: Number.MAX_SAFE_INTEGER,
    help: 'Complete URL-list passes; 0 repeats until stopped'
  },
  intervalMs: {
    flag: 'interval-ms',
    type: 'integer',
    default: 0,
    help: 'Delay between passes in milliseconds'
  },
  continueOnError: {
    flag: 'continue-on-error',
    type: 'boolean',
    default: false,
    help: 'Continue after visit errors (cleanup errors still stop)'
  },
  shutdownTimeoutMs: {
    flag: 'shutdown-timeout-ms',
    type: 'integer',
    min: 1,
    default: 5000,
    help: 'Deadline for each cleanup operation'
  },
  waitTime: {
    flag: 'wait-ms',
    type: 'integer',
    default: 500,
    help: 'Analytics dwell time after scrolling'
  },
  networkIdleTimeoutMs: {
    flag: 'network-idle-timeout-ms',
    type: 'integer',
    default: 5000,
    help: 'Soft wait for network idle after load; 0 skips it, and a timeout never fails a visit'
  },
  scrollPauseMs: {
    flag: 'scroll-pause-ms',
    type: 'integer',
    default: 250,
    help: 'Pause after each one-viewport scroll step so lazy content can load'
  },
  scrollMaxSteps: {
    flag: 'scroll-max-steps',
    type: 'integer',
    min: 1,
    default: 100,
    help: 'Upper bound on scroll steps per visit'
  },
  logging: { flag: 'logging', type: 'boolean', default: false, help: 'Log each visit' },
  debug: {
    flag: 'debug',
    type: 'boolean',
    default: false,
    help: 'Enable a visible browser and DevTools'
  },
  headless: {
    flag: 'headless',
    type: 'boolean',
    default: true,
    help: 'Run without a graphical session'
  },
  devtools: {
    flag: 'devtools',
    type: 'boolean',
    default: false,
    help: 'Open DevTools (requires a visible browser)'
  },
  stealth: {
    flag: 'stealth',
    type: 'boolean',
    default: true,
    help: 'Enable the existing stealth plugin'
  },
  executablePath: {
    flag: 'browser-path',
    type: 'path',
    default: null,
    help: 'Installed browser PATH, or managed to restore managed Chrome'
  },
  acceptInsecureCerts: {
    flag: 'accept-insecure-certs',
    type: 'boolean',
    default: false,
    help: 'Allow invalid TLS certificates for a lab'
  },
  sandbox: {
    flag: 'sandbox',
    type: 'boolean',
    default: true,
    help: 'Keep Chrome sandboxing enabled'
  },
  launchTimeoutMs: {
    flag: 'launch-timeout-ms',
    type: 'integer',
    min: 1,
    default: 30000,
    help: 'Browser launch timeout'
  },
  navigationTimeoutMs: {
    flag: 'navigation-timeout-ms',
    type: 'integer',
    min: 1,
    default: 30000,
    help: 'Per-navigation timeout'
  },
  slowMo: {
    flag: 'slow-mo-ms',
    type: 'integer',
    default: 0,
    help: 'Delay browser operations for interactive debugging'
  },
  viewport: {
    flag: 'viewport',
    type: 'viewport',
    default: { width: 1280, height: 720 },
    help: 'WIDTHxHEIGHT, or native for the browser window size'
  },
  browserArgs: {
    flag: 'browser-arg',
    type: 'array',
    default: [],
    help: 'Extra Chrome argument; repeat using --browser-arg=--flag'
  },
  sessionMode: {
    flag: 'session-mode',
    type: 'enum',
    choices: ['shared', 'isolated'],
    default: 'shared',
    help: 'Reuse session state, or isolate each visit'
  },
  criteriaTimeoutMs: {
    flag: 'criteria-timeout-ms',
    type: 'integer',
    min: 1,
    default: 10000,
    help: 'Deadline for post-navigation criteria'
  },
  reportFile: {
    flag: 'report',
    type: 'path',
    default: null,
    help: 'JSON report filename, or none to disable file output'
  },
  reportMaxVisits: {
    flag: 'report-max-visits',
    type: 'integer',
    min: 1,
    default: 1000,
    help: 'Retain the latest N visit details; totals cover all visits'
  },
  urlsFile: {
    flag: 'urls-file',
    type: 'path',
    default: path.join(ROOT, 'data.json'),
    help: 'JSON file containing {"urls": [...]}'
  }
};
const environmentName = key =>
  `TRAFFIC_BOT_${key.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase()}`;

function defaults() {
  return Object.fromEntries(
    Object.entries(SETTINGS).map(([key, spec]) => [key, structuredClone(spec.default)])
  );
}

/** Freeze a validated value and everything inside it, so a run cannot change it. */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${label} must be a JSON object`);
}

function validateValue(key, value, label) {
  const spec = SETTINGS[key];
  if (spec.type === 'enum' && !spec.choices.includes(value))
    throw new Error(`${label} must be ${spec.choices.join(' or ')}`);
  if (spec.type === 'boolean' && typeof value !== 'boolean')
    throw new Error(`${label} must be a boolean`);
  if (
    spec.type === 'integer' &&
    (!Number.isSafeInteger(value) || value < (spec.min ?? 0) || value > (spec.max ?? MAX_DELAY))
  ) {
    throw new Error(
      `${label} must be an integer between ${spec.min ?? 0} and ${spec.max ?? MAX_DELAY}`
    );
  }
  if (
    spec.type === 'path' &&
    !(['executablePath', 'reportFile'].includes(key) && value === null) &&
    (typeof value !== 'string' || value.trim() === '' || value.includes('\0'))
  ) {
    throw new Error(
      `${label} must be a non-empty path${['executablePath', 'reportFile'].includes(key) ? ' or null' : ''}`
    );
  }
  if (spec.type === 'array') {
    if (
      !Array.isArray(value) ||
      value.some(arg => typeof arg !== 'string' || !arg.startsWith('--') || arg.includes('\0'))
    ) {
      throw new Error(`${label} must be an array of Chrome arguments beginning with --`);
    }
    for (const arg of value) {
      const flag = arg.split('=')[0];
      if (['--no-sandbox', '--disable-setuid-sandbox'].includes(flag))
        throw new Error(`${label}: use sandbox: false instead of ${flag}`);
      if (['--ignore-certificate-errors', '--ignore-certifcate-errors'].includes(flag))
        throw new Error(`${label}: use acceptInsecureCerts instead of ${flag}`);
      if (['--headless', '--auto-open-devtools-for-tabs'].includes(flag)) {
        throw new Error(`${label}: ${flag} conflicts with the supported browser settings`);
      }
    }
  }
  if (spec.type === 'viewport' && value !== null) {
    object(value, label);
    if (
      Object.keys(value).some(key => !['width', 'height'].includes(key)) ||
      !Number.isInteger(value.width) ||
      value.width < 1 ||
      value.width > 16384 ||
      !Number.isInteger(value.height) ||
      value.height < 1 ||
      value.height > 16384
    ) {
      throw new Error(
        `${label} must contain width and height integers between 1 and 16384, or be null`
      );
    }
  }
}

function helpText() {
  return [
    'Usage: npm start -- [options]',
    'Each iteration visits every URL sequentially. --iterations 0 repeats until stopped.',
    'Precedence: CLI > TRAFFIC_BOT_* environment variables > JSON file > defaults.',
    '--config PATH                 Configuration JSON (TRAFFIC_BOT_CONFIG)',
    '--validate                    Validate files and settings without launching Chrome',
    '--help, -h                    Show this help',
    'Boolean options accept --no-<name> to set false.',
    ...Object.entries(SETTINGS).map(
      ([key, spec]) =>
        `--${spec.flag}${spec.type === 'boolean' ? '' : ' VALUE'}\n  ${spec.help}. Default: ${JSON.stringify(spec.default)}. Env: ${environmentName(key)}`
    )
  ].join('\n');
}

module.exports = {
  ROOT,
  SETTINGS,
  environmentName,
  defaults,
  deepFreeze,
  object,
  validateValue,
  helpText
};
