// Scope: configuration for authorized lab traffic and customer-consented PoCs.
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const MAX_DELAY = 2147483647;
// One catalog keeps defaults, parsing, validation, and CLI help consistent.
const SETTINGS = {
  iterations: { flag: 'iterations', type: 'integer', default: 1, max: Number.MAX_SAFE_INTEGER, help: 'Complete URL-list passes; 0 repeats until stopped' },
  intervalMs: { flag: 'interval-ms', type: 'integer', default: 0, help: 'Delay between passes in milliseconds' },
  continueOnError: { flag: 'continue-on-error', type: 'boolean', default: false, help: 'Continue after visit errors (cleanup errors still stop)' },
  shutdownTimeoutMs: { flag: 'shutdown-timeout-ms', type: 'integer', min: 1, default: 5000, help: 'Deadline for each cleanup operation' },
  waitTime: { flag: 'wait-ms', type: 'integer', default: 500, help: 'Analytics dwell time after scrolling' },
  logging: { flag: 'logging', type: 'boolean', default: false, help: 'Log each visit' },
  debug: { flag: 'debug', type: 'boolean', default: false, help: 'Enable a visible browser and DevTools' },
  headless: { flag: 'headless', type: 'boolean', default: true, help: 'Run without a graphical session' },
  devtools: { flag: 'devtools', type: 'boolean', default: false, help: 'Open DevTools (requires a visible browser)' },
  stealth: { flag: 'stealth', type: 'boolean', default: true, help: 'Enable the existing stealth plugin' },
  executablePath: { flag: 'browser-path', type: 'path', default: null, help: 'Installed browser PATH, or managed to restore managed Chrome' },
  acceptInsecureCerts: { flag: 'accept-insecure-certs', type: 'boolean', default: false, help: 'Allow invalid TLS certificates for a lab' },
  sandbox: { flag: 'sandbox', type: 'boolean', default: true, help: 'Keep Chrome sandboxing enabled' },
  launchTimeoutMs: { flag: 'launch-timeout-ms', type: 'integer', min: 1, default: 30000, help: 'Browser launch timeout' },
  navigationTimeoutMs: { flag: 'navigation-timeout-ms', type: 'integer', min: 1, default: 30000, help: 'Per-navigation timeout' },
  slowMo: { flag: 'slow-mo-ms', type: 'integer', default: 0, help: 'Delay browser operations for interactive debugging' },
  viewport: { flag: 'viewport', type: 'viewport', default: { width: 1280, height: 720 }, help: 'WIDTHxHEIGHT, or native for the browser window size' },
  browserArgs: { flag: 'browser-arg', type: 'array', default: [], help: 'Extra Chrome argument; repeat using --browser-arg=--flag' },
  urlsFile: { flag: 'urls-file', type: 'path', default: path.join(__dirname, 'data.json'), help: 'JSON file containing {"urls": [...]}' }
};
const environmentName = key => `TRAFFIC_BOT_${key.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase()}`;

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a JSON object`);
}

function validateValue(key, value, label) {
  const spec = SETTINGS[key];
  if (spec.type === 'boolean' && typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  if (spec.type === 'integer' && (!Number.isSafeInteger(value) || value < (spec.min ?? 0) || value > (spec.max ?? MAX_DELAY))) {
    throw new Error(`${label} must be an integer between ${spec.min ?? 0} and ${spec.max ?? MAX_DELAY}`);
  }
  if (spec.type === 'path' && !(key === 'executablePath' && value === null)
    && (typeof value !== 'string' || value.trim() === '' || value.includes('\0'))) {
    throw new Error(`${label} must be a non-empty path${key === 'executablePath' ? ' or null' : ''}`);
  }
  if (spec.type === 'array') {
    if (!Array.isArray(value) || value.some(arg => typeof arg !== 'string' || !arg.startsWith('--') || arg.includes('\0'))) {
      throw new Error(`${label} must be an array of Chrome arguments beginning with --`);
    }
    for (const arg of value) {
      const flag = arg.split('=')[0];
      if (['--no-sandbox', '--disable-setuid-sandbox'].includes(flag)) throw new Error(`${label}: use sandbox: false instead of ${flag}`);
      if (['--ignore-certificate-errors', '--ignore-certifcate-errors'].includes(flag)) throw new Error(`${label}: use acceptInsecureCerts instead of ${flag}`);
      if (['--headless', '--auto-open-devtools-for-tabs'].includes(flag)) {
        throw new Error(`${label}: ${flag} conflicts with the supported browser settings`);
      }
    }
  }
  if (spec.type === 'viewport' && value !== null) {
    object(value, label);
    if (Object.keys(value).some(key => !['width', 'height'].includes(key))
      || !Number.isInteger(value.width) || value.width < 1 || value.width > 16384
      || !Number.isInteger(value.height) || value.height < 1 || value.height > 16384) {
      throw new Error(`${label} must contain width and height integers between 1 and 16384, or be null`);
    }
  }
}

function validateLayer(layer, label, baseDir) {
  object(layer, label);
  const result = {};
  for (const [key, value] of Object.entries(layer)) {
    if (!Object.hasOwn(SETTINGS, key)) throw new Error(`${label}: unknown setting ${key}`);
    validateValue(key, value, `${label}.${key}`);
    result[key] = SETTINGS[key].type === 'path' && value !== null ? path.resolve(baseDir, value) : structuredClone(value);
  }
  // Expand this shorthand in its own layer so higher-precedence flags can override it.
  return Object.hasOwn(result, 'debug')
    ? { headless: !result.debug, devtools: result.debug, ...result }
    : result;
}

function textValue(key, value, label) {
  if (key === 'executablePath' && value === 'managed') return null;
  const type = SETTINGS[key].type;
  if (type === 'boolean') {
    if (!['true', 'false'].includes(value)) throw new Error(`${label} must be true or false`);
    return value === 'true';
  }
  if (type === 'integer') {
    if (!/^\d+$/.test(value)) throw new Error(`${label} must be a non-negative integer`);
    return Number(value);
  }
  if (type === 'viewport') {
    if (value === 'native') return null;
    const match = /^(\d+)x(\d+)$/.exec(value);
    if (!match) throw new Error(`${label} must be WIDTHxHEIGHT or native`);
    return { width: Number(match[1]), height: Number(match[2]) };
  }
  if (type === 'array') {
    try { return JSON.parse(value); } catch { throw new Error(`${label} must be a JSON array`); }
  }
  return value;
}

function environmentSettings(env) {
  const known = new Map(Object.keys(SETTINGS).map(key => [environmentName(key), key]));
  const values = {};
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith('TRAFFIC_BOT_') || name === 'TRAFFIC_BOT_CONFIG') continue;
    if (!known.has(name)) throw new Error(`Unknown environment setting ${name}`);
    values[known.get(name)] = textValue(known.get(name), value, name);
  }
  return values;
}

function legacyProfile(profile, label) {
  object(profile, label);
  const names = { executablePath: 'executablePath', headless: 'headless', defaultViewport: 'viewport',
    acceptInsecureCerts: 'acceptInsecureCerts', ignoreHTTPSErrors: 'acceptInsecureCerts',
    devtools: 'devtools', slowMo: 'slowMo', timeout: 'launchTimeoutMs' };
  const result = {};
  for (const [key, value] of Object.entries(profile)) {
    if (key === 'args') {
      if (!Array.isArray(value) || value.some(arg => typeof arg !== 'string')) throw new Error(`${label}.args must be an array of strings`);
      result.browserArgs = [];
      for (const arg of value) {
        if (['--no-sandbox', '--disable-setuid-sandbox'].includes(arg)) result.sandbox = false;
        else if (arg === '--ignore-certificate-errors') result.acceptInsecureCerts = true;
        else result.browserArgs.push(arg);
      }
    } else {
      if (!Object.hasOwn(names, key)) throw new Error(`${label}: unsupported legacy option ${key}`);
      if (key === 'ignoreHTTPSErrors' && Object.hasOwn(profile, 'acceptInsecureCerts')) {
        throw new Error(`${label}: use only acceptInsecureCerts, not ignoreHTTPSErrors`);
      }
      result[names[key]] = value;
    }
  }
  return result;
}

/** Resolve to one validated flat configuration; file paths are relative to the file. */
function resolveConfig({ file = {}, env = {}, cli = {}, baseDir = process.cwd(), cwd = process.cwd() } = {}) {
  object(file, 'config');
  const { browserOptions, ...flat } = file;
  const fromFile = validateLayer(flat, 'config', baseDir);
  const fromEnv = validateLayer(environmentSettings(env), 'environment', cwd);
  const fromCli = validateLayer(cli, 'CLI', cwd);
  const debug = fromCli.debug ?? fromEnv.debug ?? fromFile.debug ?? false;
  let legacy = {};
  if (browserOptions !== undefined) {
    object(browserOptions, 'config.browserOptions');
    for (const [mode, profile] of Object.entries(browserOptions)) {
      if (!['headless', 'debug'].includes(mode)) throw new Error(`config.browserOptions: unknown profile ${mode}`);
      const validated = validateLayer(legacyProfile(profile, `config.browserOptions.${mode}`), `config.browserOptions.${mode}`, baseDir);
      if (mode === (debug ? 'debug' : 'headless')) legacy = validated;
    }
  }
  const defaults = Object.fromEntries(Object.entries(SETTINGS).map(([key, spec]) => [key, structuredClone(spec.default)]));
  // Explicit flat keys win over legacy profile values; shorthand defaults do not.
  const fileLayer = { ...fromFile, ...legacy };
  for (const key of Object.keys(flat)) fileLayer[key] = fromFile[key];
  const config = { ...defaults, ...fileLayer, ...fromEnv, ...fromCli };
  if (config.devtools && config.headless) throw new Error('devtools requires headless: false (or --debug)');
  if (config.executablePath !== null) {
    try {
      if (!fs.statSync(config.executablePath).isFile()) throw new Error('not a file');
      fs.accessSync(config.executablePath, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    } catch {
      throw new Error('executablePath must point to an existing executable file; use --browser-path or null for managed Chrome');
    }
  }
  return config;
}

function validateUrls(urls) {
  if (!Array.isArray(urls) || urls.length === 0) throw new Error('data.urls must be a non-empty array of HTTP(S) URL strings');
  return Array.from(urls, (value, index) => {
    try {
      if (typeof value !== 'string' || value.trim() !== value || !/^https?:\/\//i.test(value)) throw new Error();
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error();
      return value;
    } catch {
      // Do not echo a malformed URL that could contain credentials.
      throw new Error(`data.urls[${index}] must be an absolute HTTP(S) URL without embedded credentials`);
    }
  });
}

function readJson(filename, label) {
  let contents;
  try { contents = fs.readFileSync(filename, 'utf8'); }
  catch (error) { throw new Error(`Cannot read ${label} file ${filename}: ${error.code}`); }
  try { return JSON.parse(contents); }
  catch { throw new Error(`${label} file ${filename} must contain valid JSON (no comments or trailing commas)`); }
}

function parseCli(args) {
  const options = { config: { type: 'string' }, validate: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } };
  for (const spec of Object.values(SETTINGS)) {
    options[spec.flag] = { type: spec.type === 'boolean' ? 'boolean' : 'string', ...(spec.type === 'array' ? { multiple: true } : {}) };
  }
  const { values } = parseArgs({ args, options, allowNegative: true });
  if (values.help) return { help: true };
  const cli = {};
  for (const [key, spec] of Object.entries(SETTINGS)) {
    const value = values[spec.flag];
    if (value !== undefined) cli[key] = ['boolean', 'array'].includes(spec.type) ? value : textValue(key, value, `--${spec.flag}`);
  }
  return { cli, configFile: values.config, validate: values.validate ?? false };
}

function loadConfiguration({ args = process.argv.slice(2), env = process.env, cwd = process.cwd() } = {}) {
  const parsed = parseCli(args);
  if (parsed.help) return parsed;
  const filename = parsed.configFile ?? env.TRAFFIC_BOT_CONFIG ?? path.join(__dirname, 'config.json');
  if (typeof filename !== 'string' || filename.trim() === '' || filename.includes('\0')) throw new Error('--config / TRAFFIC_BOT_CONFIG must be a non-empty path');
  const configFile = path.resolve(cwd, filename);
  const file = readJson(configFile, 'configuration');
  const config = resolveConfig({ file, env, cli: parsed.cli, baseDir: path.dirname(configFile), cwd });
  return { config, urls: loadUrls(config.urlsFile), validate: parsed.validate,
    legacy: Object.hasOwn(file, 'browserOptions') };
}

function loadUrls(filename) {
  const data = readJson(filename, 'URL-list');
  object(data, 'data');
  if (Object.keys(data).some(key => key !== 'urls')) throw new Error('URL-list file supports only the urls setting');
  return validateUrls(data.urls);
}

function browserOptions(config) {
  return {
    headless: config.headless, devtools: config.devtools,
    acceptInsecureCerts: config.acceptInsecureCerts,
    timeout: config.launchTimeoutMs, slowMo: config.slowMo,
    defaultViewport: config.viewport,
    ...(config.executablePath === null ? {} : { executablePath: config.executablePath }),
    args: [...(config.sandbox ? [] : ['--no-sandbox', '--disable-setuid-sandbox']), ...config.browserArgs],
    handleSIGINT: false, handleSIGTERM: false
  };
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
    ...Object.entries(SETTINGS).map(([key, spec]) =>
      `--${spec.flag}${spec.type === 'boolean' ? '' : ' VALUE'}\n  ${spec.help}. Default: ${JSON.stringify(spec.default)}. Env: ${environmentName(key)}`)
  ].join('\n');
}

module.exports = { resolveConfig, validateUrls, loadUrls, loadConfiguration, browserOptions, helpText };
