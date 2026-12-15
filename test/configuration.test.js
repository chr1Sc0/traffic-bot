// Scope: configuration and CLI tests use temporary files and never visit external targets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveConfig, validateUrls, loadConfiguration } = require('../config/index');
const { launchOptions } = require('../adapters/browser');
const Bot = require('../core/runner');

function files(t, config = {}, data = { urls: ['https://example.invalid/'] }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-bot-config-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const configFile = path.join(directory, 'config.json');
  const urlsFile = path.join(directory, 'urls.json');
  fs.writeFileSync(configFile, JSON.stringify({ urlsFile: 'urls.json', ...config }));
  fs.writeFileSync(urlsFile, JSON.stringify(data));
  return { directory, configFile, urlsFile };
}

function cli(args, options = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('TRAFFIC_BOT_'))
  );
  return spawnSync(process.execPath, [require.resolve('../index'), ...args], {
    encoding: 'utf8',
    timeout: 5000,
    ...options,
    env: { ...env, ...options.env }
  });
}

test('defaults launch headless managed Chrome with TLS verification and sandboxing', () => {
  const options = launchOptions(resolveConfig());
  assert.equal(options.headless, true);
  assert.equal(options.acceptInsecureCerts, false);
  assert.equal(options.devtools, false);
  assert.equal(Object.hasOwn(options, 'executablePath'), false);
  assert.deepEqual(options.args, []);
  assert.equal(options.timeout, 30000);
  assert.deepEqual(options.defaultViewport, { width: 1280, height: 720 });
});

test('CLI overrides environment, which overrides file, which overrides defaults', () => {
  const config = resolveConfig({
    file: { iterations: 2, intervalMs: 100, waitTime: 750, logging: true },
    env: {
      TRAFFIC_BOT_ITERATIONS: '3',
      TRAFFIC_BOT_INTERVAL_MS: '200',
      TRAFFIC_BOT_LOGGING: 'false'
    },
    cli: { iterations: 4, continueOnError: true }
  });
  assert.equal(config.iterations, 4);
  assert.equal(config.intervalMs, 200);
  assert.equal(config.waitTime, 750);
  assert.equal(config.logging, false);
  assert.equal(config.continueOnError, true);
  assert.equal(config.headless, true);
});

test('debug shorthand is expanded per layer and explicit choices can override it', () => {
  const config = resolveConfig({ file: { debug: true }, cli: { debug: false } });
  assert.equal(config.headless, true);
  assert.equal(config.devtools, false);
  const headful = resolveConfig({ file: { debug: false }, cli: { headless: false } });
  assert.equal(headful.headless, false);
  const debug = resolveConfig({ cli: { debug: true, devtools: false } });
  assert.equal(debug.headless, false);
  assert.equal(debug.devtools, false);
  assert.throws(
    () => resolveConfig({ cli: { headless: true, devtools: true } }),
    /devtools requires/
  );
});

test('rejects unknown keys, non-object configuration, and string booleans', () => {
  for (const file of [
    null,
    [],
    'config',
    { headles: true },
    { logging: 'false' },
    { stealth: 1 },
    { sandbox: null }
  ]) {
    assert.throws(() => resolveConfig({ file }), /must be|unknown/);
  }
  assert.throws(
    () => resolveConfig({ env: { TRAFFIC_BOT_HEADLES: 'true' } }),
    /Unknown environment/
  );
  assert.throws(() => resolveConfig({ env: { TRAFFIC_BOT_LOGGING: '1' } }), /true or false/);
});

test('validates every supplied layer even if a higher layer would override the bad value', () => {
  assert.throws(
    () => resolveConfig({ file: { iterations: '2' }, cli: { iterations: 3 } }),
    /config.iterations/
  );
  assert.throws(
    () => resolveConfig({ env: { TRAFFIC_BOT_INTERVAL_MS: 'NaN' }, cli: { intervalMs: 0 } }),
    /TRAFFIC_BOT_INTERVAL_MS/
  );
});

test('rejects overflowing and unbounded timeouts before launching', () => {
  for (const file of [
    { launchTimeoutMs: 0 },
    { navigationTimeoutMs: 0 },
    { navigationTimeoutMs: -1 },
    { launchTimeoutMs: 2147483648 },
    { iterations: Number.MAX_SAFE_INTEGER + 1 },
    { slowMo: 0.5 },
    { waitTime: Infinity }
  ])
    assert.throws(() => resolveConfig({ file }), /must be an integer/);
});

test('accepts valid HTTP(S) URLs and rejects malformed, unsafe, or credential-bearing entries', () => {
  const urls = ['http://localhost:8080/a?test=1', 'https://example.invalid/path#section'];
  assert.deepEqual(validateUrls(urls), urls);
  for (const value of [
    undefined,
    [],
    {},
    ['file:///tmp/test'],
    ['javascript:alert(1)'],
    ['https://'],
    ['example.invalid'],
    [' https://example.invalid'],
    [3],
    ['https://user:secret@example.invalid'],
    ['https:example.invalid']
  ]) {
    assert.throws(() => validateUrls(value), /HTTP\(S\)|JSON object/);
  }
  assert.throws(
    () => validateUrls(['https://user:secret@example.invalid']),
    error => !error.message.includes('secret')
  );
});

test('viewport and explicit browser exceptions map to supported Puppeteer options', () => {
  const config = resolveConfig({
    file: { sandbox: false, acceptInsecureCerts: true, viewport: null, slowMo: 50 }
  });
  const options = launchOptions(config);
  assert.deepEqual(options.args, ['--no-sandbox', '--disable-setuid-sandbox']);
  assert.equal(options.acceptInsecureCerts, true);
  assert.equal(options.defaultViewport, null);
  assert.equal(options.slowMo, 50);
  for (const viewport of [
    { width: 0, height: 720 },
    { width: 1280 },
    { width: 100, height: 100, typo: true },
    '1280x720'
  ]) {
    assert.throws(() => resolveConfig({ file: { viewport } }), /viewport/);
  }
});

test('rejects browser arguments that bypass the typed security and display settings', () => {
  for (const arg of [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--ignore-certificate-errors',
    '--ignore-certifcate-errors',
    '--headless=new',
    '--auto-open-devtools-for-tabs'
  ]) {
    assert.throws(() => resolveConfig({ file: { browserArgs: [arg] } }), /use |conflicts/);
  }
  assert.throws(() => resolveConfig({ file: { browserArgs: '--flag' } }), /array/);
});

test('rejects the browserOptions format removed in 2.0.0 with migration guidance', t => {
  for (const browserOptions of [{}, { headless: { headless: true } }, { debug: { slowMo: 1 } }]) {
    assert.throws(
      () => resolveConfig({ file: { iterations: 1, browserOptions } }),
      error => {
        assert.match(error.message, /config\.browserOptions was removed in 2\.0\.0/);
        for (const hint of [
          'executablePath, headless, devtools, and slowMo to the top level',
          'defaultViewport to viewport',
          'timeout to launchTimeoutMs',
          'args to browserArgs',
          'ignoreHTTPSErrors to acceptInsecureCerts',
          'README.md'
        ])
          assert.ok(error.message.includes(hint), hint);
        return true;
      }
    );
  }
  const f = files(t, { browserOptions: { headless: { headless: true } } });
  const result = cli(['--config', f.configFile, '--validate']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Traffic Bot failed: config\.browserOptions was removed in 2\.0\.0/);
});

test('checks custom browser paths before launching and resolves file paths relative to configuration', t => {
  const f = files(t);
  fs.writeFileSync(
    f.configFile,
    JSON.stringify({
      urlsFile: 'urls.json',
      executablePath: path.relative(f.directory, process.execPath)
    })
  );
  const loaded = loadConfiguration({ args: ['--config', f.configFile], env: {} });
  assert.equal(loaded.config.executablePath, process.execPath);
  assert.throws(
    () => resolveConfig({ file: { executablePath: f.directory } }),
    /existing executable/
  );
  assert.throws(
    () => resolveConfig({ file: { executablePath: path.join(f.directory, 'missing') } }),
    /existing executable/
  );
  assert.throws(() => resolveConfig({ file: { executablePath: '' } }), /non-empty path/);
});

test('URL file paths in JSON are relative to that JSON; CLI paths are relative to cwd', t => {
  const f = files(t);
  const fromFile = loadConfiguration({
    args: ['--config', f.configFile],
    env: {},
    cwd: os.tmpdir()
  });
  assert.equal(fromFile.config.urlsFile, f.urlsFile);
  const fromCli = loadConfiguration({
    args: ['--config', 'config.json', '--urls-file', 'urls.json'],
    env: {},
    cwd: f.directory
  });
  assert.equal(fromCli.config.urlsFile, f.urlsFile);
  assert.deepEqual(fromCli.urls, ['https://example.invalid/']);
});

test('selects configuration through environment or CLI, with CLI taking precedence', t => {
  const f = files(t, { iterations: 2 });
  assert.equal(
    loadConfiguration({ args: [], env: { TRAFFIC_BOT_CONFIG: f.configFile } }).config.iterations,
    2
  );
  assert.equal(
    loadConfiguration({ args: ['--config', f.configFile], env: { TRAFFIC_BOT_CONFIG: '/missing' } })
      .config.iterations,
    2
  );
});

test('reports missing files and malformed JSON without leaking file contents', t => {
  const f = files(t);
  assert.throws(
    () => loadConfiguration({ args: ['--config', path.join(f.directory, 'missing')], env: {} }),
    /Cannot read configuration/
  );
  fs.writeFileSync(f.configFile, '{"secret": "do-not-print",}');
  assert.throws(
    () => loadConfiguration({ args: ['--config', f.configFile], env: {} }),
    error => {
      assert.match(error.message, /valid JSON/);
      assert.ok(!error.message.includes('do-not-print'));
      return true;
    }
  );
  fs.writeFileSync(f.configFile, JSON.stringify({ urlsFile: 'missing.json' }));
  assert.throws(
    () => loadConfiguration({ args: ['--config', f.configFile], env: {} }),
    /Cannot read URL-list/
  );
});

test('rejects unknown keys and invalid URLs in URL-list files', t => {
  for (const data of [
    { urls: [] },
    { urls: ['file:///tmp/test'] },
    { urls: ['https://example.invalid'], typo: 1 }
  ]) {
    const f = files(t, {}, data);
    assert.throws(
      () => loadConfiguration({ args: ['--config', f.configFile], env: {} }),
      /URL|urls/
    );
  }
});

test('CLI negation overrides true values from file and environment', t => {
  const f = files(t, { continueOnError: true, stealth: true });
  const result = loadConfiguration({
    args: ['--config', f.configFile, '--no-continue-on-error', '--no-stealth', '--no-debug'],
    env: { TRAFFIC_BOT_DEBUG: 'true' }
  });
  assert.equal(result.config.continueOnError, false);
  assert.equal(result.config.stealth, false);
  assert.equal(result.config.headless, true);
  assert.equal(result.config.devtools, false);
});

test('CLI and environment parse viewport, repeated Chrome arguments, and numeric settings', t => {
  const f = files(t);
  const result = loadConfiguration({
    args: [
      '--config',
      f.configFile,
      '--viewport',
      '1440x900',
      '--browser-arg=--disable-extensions',
      '--browser-arg=--disable-gpu',
      '--navigation-timeout-ms',
      '1234'
    ],
    env: { TRAFFIC_BOT_VIEWPORT: 'native', TRAFFIC_BOT_BROWSER_ARGS: '["--disable-extensions"]' }
  });
  assert.deepEqual(result.config.viewport, { width: 1440, height: 900 });
  assert.deepEqual(result.config.browserArgs, ['--disable-extensions', '--disable-gpu']);
  assert.equal(result.config.navigationTimeoutMs, 1234);
});

test('help is usable with missing configuration and invalid environment', () => {
  const result = cli(['--help', '--config', '/missing'], { env: { TRAFFIC_BOT_DEBUG: 'invalid' } });
  assert.equal(result.status, 0);
  for (const text of [
    '--validate',
    '--browser-path',
    '--urls-file',
    '--no-',
    'TRAFFIC_BOT_EXECUTABLE_PATH'
  ]) {
    assert.ok(result.stdout.includes(text));
  }
});

test('validate mode does not load Puppeteer or launch a browser', t => {
  const f = files(t);
  const source = `const Module = require('node:module');
    const load = Module._load;
    Module._load = function(name, ...args) {
      if (name.startsWith('puppeteer')) throw new Error('must not load browser dependencies');
      return load.call(this, name, ...args);
    };
    process.argv = [process.execPath, ${JSON.stringify(require.resolve('../index'))}, '--validate', '--config', ${JSON.stringify(f.configFile)}];
    require(${JSON.stringify(require.resolve('../index'))});`;
  const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Configuration valid.*No browser launched/);
});

test('CLI validation returns nonzero for invalid input and unsupported values', t => {
  const f = files(t);
  for (const args of [
    ['--viewport', 'wide'],
    ['--launch-timeout-ms', '0'],
    ['--iterations', '1e3'],
    ['--browser-path', path.join(f.directory, 'missing')],
    ['--unknown']
  ]) {
    const result = cli(['--config', f.configFile, '--validate', ...args]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Traffic Bot failed:/);
  }
});

test('programmatic runner rejects invalid browser settings and URLs before launching', async () => {
  for (const options of [
    { config: { headless: 'true' }, urls: ['https://example.invalid'] },
    { config: {}, urls: ['file:///tmp/test'] }
  ]) {
    const bot = new Bot({ ...options, launch: async () => assert.fail('must not launch') });
    await assert.rejects(bot.run(), /must be/);
  }
});

test('runner applies browser and navigation timeouts without changing lifecycle cleanup', async () => {
  let launchOptions;
  let navigationOptions;
  let closed = false;
  const bot = new Bot({
    config: { launchTimeoutMs: 1234, navigationTimeoutMs: 5678, waitTime: 0 },
    urls: ['https://example.invalid/'],
    launch: async options => {
      launchOptions = options;
      return {
        async newPage() {
          return {
            async goto(url, options) {
              navigationOptions = options;
            },
            async waitForNetworkIdle() {},
            async evaluate() {
              return { atBottom: true, height: 100 };
            },
            async close() {}
          };
        },
        async close() {
          closed = true;
        }
      };
    }
  });
  await bot.run();
  assert.equal(launchOptions.timeout, 1234);
  assert.equal(launchOptions.headless, true);
  assert.equal(navigationOptions.timeout, 5678);
  assert.equal(closed, true);
});

test('CLI or environment can restore managed Chrome over a custom executable', t => {
  const f = files(t, { executablePath: process.execPath });
  const environment = loadConfiguration({
    args: ['--config', f.configFile],
    env: { TRAFFIC_BOT_EXECUTABLE_PATH: 'managed' }
  });
  assert.equal(environment.config.executablePath, null);
  const commandLine = loadConfiguration({
    args: ['--config', f.configFile, '--browser-path', 'managed'],
    env: { TRAFFIC_BOT_EXECUTABLE_PATH: process.execPath }
  });
  assert.equal(commandLine.config.executablePath, null);
});

test('runner uses its configured URL file when no inline URL list is supplied', async t => {
  const f = files(t);
  const visited = [];
  const bot = new Bot({
    config: { urlsFile: f.urlsFile, waitTime: 0 },
    launch: async () => ({
      async newPage() {
        return {
          async goto(url) {
            visited.push(url);
          },
          async waitForNetworkIdle() {},
          async evaluate() {
            return { atBottom: true, height: 100 };
          },
          async close() {}
        };
      },
      async close() {}
    })
  });
  await bot.run();
  assert.deepEqual(visited, ['https://example.invalid/']);
});

test('the runner uses configuration from loadConfiguration as is, without resolving it again', t => {
  const f = files(t, { iterations: 2 });
  const loaded = loadConfiguration({ args: ['--config', f.configFile], env: {} });
  const bot = new Bot({ config: loaded.config, urls: loaded.urls });
  assert.equal(bot.config, loaded.config);
  assert.equal(bot.urls, loaded.urls);
});

test('resolved configuration and URLs are deeply frozen and run() leaves them unchanged', async () => {
  const urls = [{ url: 'https://example.invalid/', expect: { status: 200 } }];
  const bot = new Bot({
    config: { waitTime: 0, scrollPauseMs: 0, browserArgs: ['--disable-gpu'] },
    urls,
    launch: async () => ({
      async newPage() {
        return {
          async goto() {
            return { status: () => 200 };
          },
          async waitForNetworkIdle() {},
          async evaluate() {
            return { atBottom: true, height: 100 };
          },
          async close() {}
        };
      },
      async close() {}
    })
  });
  const { config } = bot;
  for (const value of [config, config.viewport, config.browserArgs, bot.urls, bot.urls[0].expect])
    assert.ok(Object.isFrozen(value));
  assert.notEqual(bot.urls, urls, 'the caller keeps its own mutable list');
  for (const key of ['config', 'urls'])
    assert.equal(Object.getOwnPropertyDescriptor(bot, key).writable, false);
  const snapshot = structuredClone({ config, urls: bot.urls });
  assert.equal((await bot.run()).summary.criteriaSatisfied, 1);
  assert.equal(bot.config, config);
  assert.deepEqual(structuredClone({ config: bot.config, urls: bot.urls }), snapshot);
});
