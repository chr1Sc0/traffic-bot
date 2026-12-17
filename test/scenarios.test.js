// Scope: scenario/report tests use fake browsers and local temporary files only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const Bot = require('../core/runner');
const { validateUrls, resolveConfig, loadConfiguration } = require('../config/index');
const { redactUrl, redactText } = require('../report/reporting');
const { RunError, VisitError } = require('../core/errors');

function fixture({
  urls = ['https://example.invalid/'],
  config = {},
  status = 200,
  navigate,
  selector,
  pageClose,
  contextClose,
  browserClose
} = {}) {
  const pages = [];
  const events = [];
  const logs = [];
  function newPage() {
    const page = new EventEmitter();
    page.url = () => 'https://example.invalid/final?private=redirect-secret#fragment-secret';
    page.goto = async url => {
      events.push('goto');
      if (navigate) await navigate(page, url);
      return { status: () => status };
    };
    page.evaluate = async () => ({ atBottom: true, height: 100 });
    page.waitForNetworkIdle = async () => {};
    page.waitForSelector = selector ?? (async () => ({ async dispose() {} }));
    page.close = async () => {
      events.push('page.close');
      if (pageClose) await pageClose(page);
    };
    pages.push(page);
    return page;
  }
  const browser = {
    async newPage() {
      events.push('shared.page');
      return newPage();
    },
    async createBrowserContext() {
      events.push('context.create');
      return {
        async newPage() {
          events.push('isolated.page');
          return newPage();
        },
        async close() {
          events.push('context.close');
          if (contextClose) await contextClose();
        }
      };
    },
    async version() {
      return 'Chrome/test-version';
    },
    async close() {
      events.push('browser.close');
      if (browserClose) await browserClose(pages);
    }
  };
  const bot = new Bot({
    config: { waitTime: 0, scrollPauseMs: 0, criteriaTimeoutMs: 20, ...config },
    urls,
    launch: async () => browser,
    logger: { log: value => logs.push(value), error: value => logs.push(value) }
  });
  return { bot, browser, pages, events, logs };
}

function reportPath(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-bot-report-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, 'report.json');
}

function response(url, status) {
  return { url: () => url, status: () => status };
}

test('navigation-only entries record HTTP errors without claiming criteria success', async () => {
  const f = fixture({ status: 404 });
  const report = await f.bot.run();
  assert.equal(report.visits[0].httpStatus, 404);
  assert.equal(report.visits[0].outcome, 'navigation_completed');
  assert.equal(report.summary.succeeded, 1);
  assert.equal(report.summary.criteriaSatisfied, 0);
  assert.equal(report.schemaVersion, 3);
  assert.equal(report.runtime.browserVersion, 'Chrome/test-version');
  assert.equal(report.runtime.toolVersion, require('../package.json').version);
  assert.equal(report.settings.sessionMode, 'shared');
  assert.ok(report.visits[0].durationMs >= 0);
  assert.ok(report.finishedAt);
});

test('an expected 403 block response is verified success', async () => {
  const f = fixture({
    status: 403,
    urls: [{ url: 'https://example.invalid/', expect: { status: 403 } }]
  });
  const report = await f.bot.run();
  assert.equal(report.visits[0].outcome, 'criteria_satisfied');
  assert.equal(report.summary.criteriaSatisfied, 1);
  assert.deepEqual(report.visits[0].criteria, [
    { type: 'http_status', outcome: 'passed', expected: 403, observed: 403 }
  ]);
});

test('all configured criteria must pass and early responses are captured before navigation completes', async () => {
  let visibleOptions;
  const f = fixture({
    urls: [
      {
        url: 'https://example.invalid/',
        expect: {
          status: 200,
          selector: '#ready',
          response: { urlIncludes: '/beacon', status: 204 }
        }
      }
    ],
    navigate(page) {
      page.emit('response', response('https://analytics.invalid/beacon?token=beacon-secret', 204));
    },
    selector: async (selector, options) => {
      assert.equal(selector, '#ready');
      visibleOptions = options;
      return { async dispose() {} };
    }
  });
  const report = await f.bot.run();
  assert.equal(report.visits[0].criteria.length, 3);
  assert.equal(report.summary.criteriaSatisfied, 1);
  assert.equal(visibleOptions.visible, true);
  assert.equal(visibleOptions.timeout, 20);
  assert.equal(f.pages[0].listenerCount('response'), 0);
  assert.ok(!JSON.stringify(report).includes('beacon-secret'));
});

test('a status mismatch fails fast and leaves a complete partial report', async t => {
  const filename = reportPath(t);
  const f = fixture({
    urls: [
      { url: 'https://example.invalid/', expect: { status: 403 } },
      'https://example.invalid/next'
    ],
    config: { reportFile: filename }
  });
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.status, 'failed');
    assert.equal(error.report.visits[0].outcome, 'criteria_failed');
    assert.equal(error.report.visits[0].error.category, 'criteria_failed');
    assert.ok(error instanceof RunError);
    assert.ok(error.cause instanceof VisitError);
    assert.equal(error.cause.category, 'criteria_failed');
    assert.match(error.message, /Visit failed.*Success criteria were not satisfied/);
    return true;
  });
  const disk = JSON.parse(fs.readFileSync(filename, 'utf8'));
  assert.equal(disk.summary.failed, 1);
  assert.equal(disk.summary.navigationCompleted, 1);
  assert.equal(disk.summary.iterations, 0);
  assert.equal(disk.visits.length, 1);
  assert.equal(f.events.at(-1), 'browser.close');
  assert.deepEqual(fs.readdirSync(path.dirname(filename)), ['report.json']);
});

test('continueOnError records criterion failures and continues without retrying', async () => {
  const f = fixture({
    urls: [
      { url: 'https://example.invalid/', expect: { status: 403 } },
      'https://example.invalid/next'
    ],
    config: { continueOnError: true }
  });
  const report = await f.bot.run();
  assert.equal(report.status, 'failed');
  assert.equal(report.summary.failed, 1);
  assert.equal(report.summary.succeeded, 1);
  assert.equal(report.summary.iterations, 1);
  assert.equal(report.visits.length, 2);
});

test('selector timeout is distinguished from navigation failure', async () => {
  const f = fixture({
    urls: [{ url: 'https://example.invalid/', expect: { selector: '#missing' } }],
    selector: async () => {
      const error = new Error('not visible');
      error.name = 'TimeoutError';
      throw error;
    }
  });
  await assert.rejects(f.bot.run(), error => {
    const visit = error.report.visits[0];
    assert.equal(visit.outcome, 'criteria_timeout');
    assert.equal(visit.navigationCompleted, true);
    assert.equal(visit.criteria[0].outcome, 'timed_out');
    return true;
  });
});

test('response with the wrong status cannot satisfy the network criterion', async () => {
  const f = fixture({
    urls: [
      {
        url: 'https://example.invalid/',
        expect: { response: { urlIncludes: '/beacon', status: 204 } }
      }
    ],
    navigate(page) {
      page.emit('response', response('https://analytics.invalid/beacon', 500));
    }
  });
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.visits[0].outcome, 'criteria_timeout');
    assert.equal(f.pages[0].listenerCount('response'), 0);
    return true;
  });
});

test('selector evaluation errors are recorded without echoing browser error secrets', async () => {
  const f = fixture({
    urls: [{ url: 'https://example.invalid/', expect: { selector: '#ready' } }],
    selector: async () => {
      throw new Error('engine secret that must not be logged');
    }
  });
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.visits[0].error.category, 'criteria_error');
    assert.ok(!JSON.stringify(error.report).includes('engine secret'));
    return true;
  });
});

test('isolated mode creates and closes a fresh context for every visit', async () => {
  const f = fixture({ config: { sessionMode: 'isolated', iterations: 2 } });
  const report = await f.bot.run();
  assert.equal(report.summary.succeeded, 2);
  assert.deepEqual(f.events, [
    'context.create',
    'isolated.page',
    'goto',
    'page.close',
    'context.close',
    'context.create',
    'isolated.page',
    'goto',
    'page.close',
    'context.close',
    'browser.close'
  ]);
});

test('page cleanup failure still closes the isolated context and stops even with continueOnError', async () => {
  const f = fixture({
    config: { sessionMode: 'isolated', continueOnError: true, iterations: 2 },
    pageClose: async () => {
      throw new Error('page close failed');
    }
  });
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.visits[0].error.category, 'cleanup_error');
    return true;
  });
  assert.deepEqual(f.events.slice(-3), ['page.close', 'context.close', 'browser.close']);
  assert.equal(f.pages.length, 1);
});

test('a page whose target is already gone is not a cleanup failure', async () => {
  // Seen on a real site: the tab vanished during navigation, then closing it failed.
  const f = fixture({
    config: { sessionMode: 'isolated', continueOnError: true, iterations: 2 },
    navigate: async page => {
      page.isClosed = () => true;
      throw new Error('Navigating frame was detached');
    },
    pageClose: async () => {
      throw new Error('Protocol error (Target.closeTarget): No target with given id found');
    }
  });
  // continueOnError keeps going because the failure is the visit's, not a fatal cleanup.
  const report = await f.bot.run();
  assert.equal(report.visits.length, 2);
  for (const visit of report.visits) {
    assert.equal(visit.error.category, 'navigation_error');
    assert.ok(!visit.error.message.includes('cleanup'));
  }
  assert.equal(f.events.filter(event => event === 'context.close').length, 2);
  assert.equal(f.events.at(-1), 'browser.close');
});

test('context cleanup failure is a fatal lifecycle error', async () => {
  const f = fixture({
    config: { sessionMode: 'isolated' },
    contextClose: async () => {
      throw new Error('context close failed');
    }
  });
  await assert.rejects(
    f.bot.run(),
    error => error.report.visits[0].error.category === 'cleanup_error'
  );
  assert.equal(f.events.at(-1), 'browser.close');
});

test('interruption cancels criteria waits and writes partial results', async t => {
  const controller = new AbortController();
  const filename = reportPath(t);
  const f = fixture({
    config: { reportFile: filename, criteriaTimeoutMs: 60000, sessionMode: 'isolated' },
    urls: [
      {
        url: 'https://example.invalid/',
        expect: { status: 200, response: { urlIncludes: '/never' } }
      }
    ],
    navigate() {
      setTimeout(() => controller.abort(), 20);
    }
  });
  const report = await f.bot.run({ signal: controller.signal });
  assert.equal(report.status, 'interrupted');
  assert.equal(report.summary.interrupted, true);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.visits[0].outcome, 'interrupted');
  assert.equal(report.visits[0].criteria[0].outcome, 'passed');
  assert.equal(report.visits[0].criteria[1].outcome, 'interrupted');
  assert.equal(f.pages[0].listenerCount('response'), 0);
  assert.equal(JSON.parse(fs.readFileSync(filename, 'utf8')).status, 'interrupted');
  assert.equal(f.events.filter(value => value === 'browser.close').length, 1);
});

test('launch failure still writes report metadata and a categorized error', async t => {
  const filename = reportPath(t);
  const f = fixture({ config: { reportFile: filename } });
  f.bot.launch = async () => {
    throw new Error('could not start Chrome');
  };
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.errors[0].category, 'browser_launch_error');
    return true;
  });
  const disk = JSON.parse(fs.readFileSync(filename, 'utf8'));
  assert.equal(disk.status, 'failed');
  assert.equal(disk.runtime.browserVersion, null);
  assert.deepEqual(disk.visits, []);
});

test('visit retention is bounded while aggregate counts cover the entire run', async () => {
  const report = await fixture({ config: { iterations: 5, reportMaxVisits: 2 } }).bot.run();
  assert.equal(report.visits.length, 2);
  assert.equal(report.omittedVisits, 3);
  assert.equal(report.summary.succeeded, 5);
  assert.equal(report.summary.navigationCompleted, 5);
  assert.equal(report.visits[0].iteration, 4);
});

test('report checkpoints are valid JSON before the next visit starts', async t => {
  const filename = reportPath(t);
  let calls = 0;
  const f = fixture({
    config: { iterations: 2, reportFile: filename },
    navigate() {
      const disk = JSON.parse(fs.readFileSync(filename, 'utf8'));
      assert.equal(disk.status, 'running');
      assert.equal(disk.visits.length, calls++);
    }
  });
  await f.bot.run();
  assert.equal(JSON.parse(fs.readFileSync(filename, 'utf8')).status, 'completed');
});

test('report write failure fails before launching and removes temporary files', async t => {
  const filename = reportPath(t);
  t.mock.method(fsp, 'rename', async () => {
    throw new Error('disk write failed');
  });
  const f = fixture({ config: { reportFile: filename } });
  f.bot.launch = async () => assert.fail('must not launch');
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.status, 'failed');
    assert.equal(error.report.errors[0].category, 'report_error');
    return true;
  });
  assert.deepEqual(fs.readdirSync(path.dirname(filename)), []);
});

test('reports and logs redact URLs, credentials, query values, fragments, and browser error URLs', async t => {
  const filename = reportPath(t);
  const f = fixture({
    config: { reportFile: filename, logging: true },
    urls: ['https://example.invalid/?password=target-secret&custom=opaque-secret'],
    navigate() {
      throw new Error(
        'failed https://user:credential-secret@example.invalid/?access_token=error-secret'
      );
    }
  });
  await assert.rejects(f.bot.run());
  const output = fs.readFileSync(filename, 'utf8') + f.logs.join('\n');
  for (const secret of [
    'target-secret',
    'opaque-secret',
    'credential-secret',
    'error-secret',
    'redirect-secret',
    'fragment-secret'
  ]) {
    assert.ok(!output.includes(secret), secret);
  }
  assert.equal(
    redactUrl('https://user:pass@example.invalid/?custom=hidden#secret'),
    'https://example.invalid/?custom=REDACTED#REDACTED'
  );
  assert.ok(!redactText('selector a[href="/beacon?custom=hidden"]').includes('hidden'));
  assert.ok(
    !redactText('Bearer confidential token=private password="secret"').includes('confidential')
  );
});

test('metadata omits raw browser arguments and customer file locations', async () => {
  const report = await fixture({
    config: { browserArgs: ['--proxy-server=https://user:secret@example.invalid'] }
  }).bot.run();
  assert.ok(!JSON.stringify(report).includes('proxy-server'));
  assert.ok(!Object.hasOwn(report.settings, 'urlsFile'));
});

test('validates structured visits, all criteria, session modes, and report paths', t => {
  const valid = [
    {
      url: 'https://example.invalid',
      expect: {
        status: 403,
        selector: '#challenge',
        response: { urlIncludes: '/beacon', status: 204 }
      }
    }
  ];
  assert.deepEqual(validateUrls(valid), valid);
  for (const entry of [
    { url: 'https://example.invalid', typo: true },
    { url: 'https://example.invalid', expect: {} },
    { url: 'https://example.invalid', expect: { status: '200' } },
    { url: 'https://example.invalid', expect: { status: 600 } },
    { url: 'https://example.invalid', expect: { selector: ' ' } },
    { url: 'https://example.invalid', expect: { response: { urlIncludes: '' } } },
    {
      url: 'https://example.invalid',
      expect: { response: { urlIncludes: '/beacon', status: 99 } }
    },
    { url: 'https://example.invalid', expect: { unknown: true } }
  ])
    assert.throws(() => validateUrls([entry]));
  assert.throws(() => resolveConfig({ file: { sessionMode: 'private' } }), /shared or isolated/);
  assert.throws(() => resolveConfig({ file: { criteriaTimeoutMs: 0 } }), /integer/);
  assert.throws(() => resolveConfig({ file: { reportMaxVisits: 0 } }), /integer/);
  const filename = reportPath(t);
  assert.throws(
    () => resolveConfig({ file: { reportFile: filename, urlsFile: filename } }),
    /overwrite/
  );
  assert.throws(
    () => resolveConfig({ file: { reportFile: path.join(filename, 'missing', 'report.json') } }),
    /writable parent/
  );
});

test('CLI selects session/report settings and validate mode does not create report files', t => {
  const filename = reportPath(t);
  const configFile = path.join(path.dirname(filename), 'config.json');
  const urlsFile = path.join(path.dirname(filename), 'urls.json');
  fs.writeFileSync(configFile, JSON.stringify({ urlsFile: 'urls.json', sessionMode: 'shared' }));
  fs.writeFileSync(urlsFile, JSON.stringify({ urls: ['https://example.invalid/'] }));
  const loaded = loadConfiguration({
    args: ['--config', configFile, '--session-mode', 'isolated', '--report', filename],
    env: {}
  });
  assert.equal(loaded.config.sessionMode, 'isolated');
  assert.equal(loaded.config.reportFile, filename);
  const result = spawnSync(
    process.execPath,
    [require.resolve('../index'), '--config', configFile, '--report', filename, '--validate'],
    { encoding: 'utf8', timeout: 5000 }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(filename), false);
  assert.throws(
    () => loadConfiguration({ args: ['--config', configFile, '--report', configFile], env: {} }),
    /overwrite/
  );
});

test('browser-owned interruption does not report a second page-close attempt as failure', async () => {
  const controller = new AbortController();
  const f = fixture({
    config: { criteriaTimeoutMs: 60000 },
    urls: [{ url: 'https://example.invalid/', expect: { response: { urlIncludes: '/never' } } }],
    navigate() {
      setTimeout(() => controller.abort(), 20);
    },
    pageClose() {
      throw new Error('Protocol error (Target.closeTarget): No target with given id found');
    }
  });
  const report = await f.bot.run({ signal: controller.signal });
  assert.equal(report.status, 'interrupted');
  assert.equal(report.visits[0].outcome, 'interrupted');
  assert.equal(f.events.filter(value => value === 'browser.close').length, 1);
});

test('custom AbortSignal reasons still produce interrupted reports', async () => {
  for (const reason of [null, 'operator stop']) {
    const controller = new AbortController();
    controller.abort(reason);
    const f = fixture();
    f.bot.launch = async () => assert.fail('must not launch');
    assert.equal((await f.bot.run({ signal: controller.signal })).status, 'interrupted');
  }
  const controller = new AbortController();
  const f = fixture({
    config: { criteriaTimeoutMs: 60000 },
    urls: [{ url: 'https://example.invalid/', expect: { response: { urlIncludes: '/never' } } }],
    navigate() {
      setTimeout(() => controller.abort('operator stop'), 20);
    }
  });
  assert.equal((await f.bot.run({ signal: controller.signal })).visits[0].outcome, 'interrupted');
});
