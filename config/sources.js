// Scope: configuration for authorized lab traffic and customer-consented PoCs.
// Configuration sources: the JSON file, TRAFFIC_BOT_* environment variables, and CLI flags,
// each validated as its own layer and merged by precedence (CLI > environment > file).
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const {
  ROOT,
  SETTINGS,
  environmentName,
  defaults,
  deepFreeze,
  object,
  validateValue
} = require('./schema');
const { readJson } = require('./json');
const { validateUrls, loadUrls, resolveJourneyInputs, checkAllowedHosts } = require('./urls');

// Removed in 2.0.0; name the replacement for each old option so users can migrate.
const LEGACY_BROWSER_OPTIONS =
  'config.browserOptions was removed in 2.0.0. Move executablePath, headless, devtools, and ' +
  'slowMo to the top level; rename defaultViewport to viewport, timeout to launchTimeoutMs, ' +
  'args to browserArgs, and ignoreHTTPSErrors to acceptInsecureCerts. ' +
  'See "Configuration removed in 2.0.0" in README.md.';
// Configurations and URL lists produced here, so they are never resolved twice.
const resolved = new WeakSet();

function validateLayer(layer, label, baseDir) {
  object(layer, label);
  const result = {};
  for (const [key, value] of Object.entries(layer)) {
    if (!Object.hasOwn(SETTINGS, key)) throw new Error(`${label}: unknown setting ${key}`);
    validateValue(key, value, `${label}.${key}`);
    result[key] =
      SETTINGS[key].type === 'path' && value !== null
        ? path.resolve(baseDir, value)
        : structuredClone(value);
  }
  // Expand this shorthand in its own layer so higher-precedence flags can override it.
  return Object.hasOwn(result, 'debug')
    ? { headless: !result.debug, devtools: result.debug, ...result }
    : result;
}

function textValue(key, value, label) {
  if (
    (key === 'executablePath' && value === 'managed') ||
    (key === 'reportFile' && value === 'none') ||
    (key === 'startAt' && value === 'now')
  )
    return null;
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
  if (type === 'array' || type === 'hosts') {
    try {
      return JSON.parse(value);
    } catch {
      throw new Error(`${label} must be a JSON array`);
    }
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

/**
 * Resolve to one validated, deeply frozen flat configuration. File paths are relative to
 * the file; environment and CLI paths are relative to cwd.
 */
function resolveConfig({
  file = {},
  env = {},
  cli = {},
  baseDir = process.cwd(),
  cwd = process.cwd()
} = {}) {
  object(file, 'config');
  if (Object.hasOwn(file, 'browserOptions')) throw new Error(LEGACY_BROWSER_OPTIONS);
  const config = {
    ...defaults(),
    ...validateLayer(file, 'config', baseDir),
    ...validateLayer(environmentSettings(env), 'environment', cwd),
    ...validateLayer(cli, 'CLI', cwd)
  };
  // One spelling for every source: equal instants compare equal and reports show UTC.
  if (config.startAt !== null) config.startAt = new Date(config.startAt).toISOString();
  if (config.devtools && config.headless)
    throw new Error('devtools requires headless: false (or --debug)');
  if (config.executablePath !== null) {
    try {
      if (!fs.statSync(config.executablePath).isFile()) throw new Error('not a file');
      fs.accessSync(
        config.executablePath,
        process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK
      );
    } catch {
      throw new Error(
        'executablePath must point to an existing executable file; use --browser-path or null for managed Chrome'
      );
    }
  }
  if (config.reportFile !== null) {
    if ([config.urlsFile, config.executablePath].includes(config.reportFile))
      throw new Error('reportFile must not overwrite input files');
    try {
      const directory = path.dirname(config.reportFile);
      if (!fs.statSync(directory).isDirectory()) throw new Error();
      fs.accessSync(directory, fs.constants.W_OK);
      if (fs.existsSync(config.reportFile) && !fs.statSync(config.reportFile).isFile())
        throw new Error();
    } catch {
      throw new Error(
        'reportFile must have an existing writable parent directory and identify a file'
      );
    }
  }
  resolved.add(deepFreeze(config));
  return config;
}

/**
 * Resolve the runner's settings once: a configuration from resolveConfig passes through
 * unchanged, and anything else is treated as a configuration file layer. URLs come from
 * the given list, or from config.urlsFile when none is given. Both results are frozen.
 */
function resolveSettings({ config = {}, urls } = {}) {
  const settings = resolved.has(config) ? config : resolveConfig({ file: config });
  if (urls !== undefined && resolved.has(urls)) {
    checkAllowedHosts(urls, settings.allowedHosts);
    return { config: settings, urls };
  }
  const list = urls === undefined ? loadUrls(settings.urlsFile) : validateUrls(urls);
  checkAllowedHosts(list, settings.allowedHosts);
  resolved.add(list);
  return { config: settings, urls: list };
}

function parseCli(args) {
  const options = {
    config: { type: 'string' },
    validate: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }
  };
  for (const spec of Object.values(SETTINGS)) {
    options[spec.flag] = {
      type: spec.type === 'boolean' ? 'boolean' : 'string',
      ...(['array', 'hosts'].includes(spec.type) ? { multiple: true } : {})
    };
  }
  const { values } = parseArgs({ args, options, allowNegative: true });
  if (values.help) return { help: true };
  const cli = {};
  for (const [key, spec] of Object.entries(SETTINGS)) {
    const value = values[spec.flag];
    if (value !== undefined)
      cli[key] = ['boolean', 'array', 'hosts'].includes(spec.type)
        ? value
        : textValue(key, value, `--${spec.flag}`);
  }
  return { cli, configFile: values.config, validate: values.validate ?? false };
}

function loadConfiguration({
  args = process.argv.slice(2),
  env = process.env,
  cwd = process.cwd()
} = {}) {
  const parsed = parseCli(args);
  if (parsed.help) return parsed;
  const filename = parsed.configFile ?? env.TRAFFIC_BOT_CONFIG ?? path.join(ROOT, 'config.json');
  if (typeof filename !== 'string' || filename.trim() === '' || filename.includes('\0'))
    throw new Error('--config / TRAFFIC_BOT_CONFIG must be a non-empty path');
  const configFile = path.resolve(cwd, filename);
  const file = readJson(configFile, 'configuration');
  const config = resolveConfig({
    file,
    env,
    cli: parsed.cli,
    baseDir: path.dirname(configFile),
    cwd
  });
  if (config.reportFile === configFile)
    throw new Error('reportFile must not overwrite the configuration file');
  const settings = resolveSettings({ config });
  // Fail on a missing journey input now, so --validate catches it without launching Chrome.
  resolveJourneyInputs(settings.urls, env);
  return { ...settings, validate: parsed.validate };
}

module.exports = { resolveConfig, resolveSettings, parseCli, loadConfiguration, readJson };
