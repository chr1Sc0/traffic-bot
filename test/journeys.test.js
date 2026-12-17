// Scope: journey and scheduling checks use fake browsers and local temporary files only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Bot = require('../core/runner');
const {
  validateUrls,
  resolveConfig,
  loadConfiguration,
  resolveJourneyInputs
} = require('../config/index');
const { validTimestamp } = require('../config/schema');
const { createSchedule } = require('../core/scheduling');

function fixture({
  urls = ['https://example.invalid/start'],
  config = {},
  env = {},
  failFill,
  fill,
  navigate,
  click,
  wait,
  launch,
  browserClose,
  pageClose,
  evaluate
} = {}) {
  const events = [];
  const pages = [];
  const logs = [];
  const starts = [];
  let armed = false;
  const makePage = () => {
    const page = new EventEmitter();
    let current = 'about:blank';
    page.url = () => current;
    page.waitForNetworkIdle = async () => {};
    page.goto = async url => {
      current = url;
      events.push(`navigate:${url}`);
      starts.push(performance.now());
      if (navigate) await navigate(url);
      return { status: () => 200 };
    };
    page.locator = selector => ({
      setTimeout() {
        return this;
      },
      async fill(value, options) {
        events.push(`fill:${selector}`);
        if (fill) await fill(value, options);
        if (failFill) throw new Error(`Could not fill ${value}`);
      },
      async click(options) {
        events.push(`click:${selector}`);
        if (click) return click(options);
        assert.equal(
          armed,
          true,
          'navigation observer must be armed before a navigation-producing click'
        );
      }
    });
    page.waitForNavigation = async () => {
      armed = true;
      return { status: () => 201 };
    };
    page.waitForSelector = async (selector, options) => {
      events.push(`wait:${selector}`);
      if (wait) await wait(selector, options);
      return { async dispose() {} };
    };
    page.evaluate = async () => {
      events.push('scroll');
      return evaluate ? evaluate() : { atBottom: true, height: 100 };
    };
    page.close = async () => {
      events.push('page.close');
      if (pageClose) await pageClose();
    };
    pages.push(page);
    return page;
  };
  const browser = {
    async newPage() {
      events.push('shared.page');
      return makePage();
    },
    async createBrowserContext() {
      events.push('context.create');
      return {
        async newPage() {
          return makePage();
        },
        async close() {
          events.push('context.close');
        }
      };
    },
    async version() {
      return 'Chrome/test';
    },
    async close() {
      events.push('browser.close');
      if (browserClose) await browserClose();
    }
  };
  const bot = new Bot({
    config: { waitTime: 0, scrollPauseMs: 0, ...config },
    urls,
    env,
    launch:
      launch ??
      (async () => {
        events.push('launch');
        return browser;
      }),
    logger: { log: value => logs.push(value), error: value => logs.push(value) }
  });
  return { bot, events, pages, logs, starts, browser };
}

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-bot-journey-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('journey executes steps in one isolated context and checks the final awaited response', async () => {
  const f = fixture({
    config: { sessionMode: 'isolated' },
    env: { LAB_VALUE: 'input-secret' },
    urls: [
      {
        name: 'Login journey',
        url: 'https://example.invalid/start',
        steps: [
          { action: 'fill', selector: '#username', value: { env: 'LAB_VALUE' } },
          { action: 'wait', ms: 1 },
          { action: 'wait', selector: '#submit' },
          { action: 'navigate', url: '/login' },
          { action: 'click', selector: '#submit', waitForNavigation: true },
          { action: 'scroll', delayMs: 0 }
        ],
        expect: { status: 201 }
      }
    ]
  });
  const report = await f.bot.run();
  assert.equal(f.pages.length, 1);
  assert.equal(f.events.filter(value => value === 'context.create').length, 1);
  assert.equal(report.visits[0].steps.length, 6);
  assert.ok(report.visits[0].steps.every(step => step.outcome === 'passed'));
  assert.equal(report.visits[0].httpStatus, 201);
  assert.equal(report.summary.navigationCompleted, 3);
  assert.equal(report.visits[0].name, 'Login journey');
  assert.equal(report.visits[0].outcome, 'criteria_satisfied');
  assert.deepEqual(f.events.slice(-3), ['page.close', 'context.close', 'browser.close']);
  assert.ok(!JSON.stringify(report).includes('input-secret'));
});

test('step failure preserves earlier results, masks filled input, and skips remaining steps', async () => {
  const f = fixture({
    failFill: true,
    config: { logging: true },
    env: { LAB_PASSWORD: 'opaque-sensitive-value' },
    urls: [
      {
        url: 'https://example.invalid/',
        steps: [
          { action: 'wait', ms: 0 },
          { action: 'fill', selector: '#password', value: { env: 'LAB_PASSWORD' } },
          { action: 'navigate', url: '/must-not-run' }
        ]
      }
    ]
  });
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.visits[0].steps.length, 2);
    assert.equal(error.report.visits[0].steps[1].error.category, 'journey_step_error');
    assert.ok(!JSON.stringify(error.report).includes('opaque-sensitive-value'));
    assert.ok(!error.message.includes('opaque-sensitive-value'));
    return true;
  });
  assert.ok(f.logs.every(line => !line.includes('opaque-sensitive-value')));
  assert.ok(!f.events.includes('navigate:https://example.invalid/must-not-run'));
  assert.equal(f.events.at(-1), 'browser.close');
});

test('step deadlines bound a stalled input action and preserve cleanup', async () => {
  const f = fixture({
    config: { stepTimeoutMs: 20 },
    fill: () => new Promise(() => {}),
    urls: [
      {
        url: 'https://example.invalid/',
        steps: [{ action: 'fill', selector: '#input', value: 'sample' }]
      }
    ]
  });
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.visits[0].outcome, 'step_timeout');
    assert.equal(error.report.visits[0].steps[0].outcome, 'timed_out');
    return true;
  });
  assert.equal(f.events.at(-1), 'browser.close');
});

test('a long scroll gets its planned pauses on top of the step timeout', async () => {
  // 6 steps with 15 ms pauses take about 90 ms, far past the 20 ms step timeout.
  let height = 0;
  const f = fixture({
    config: { stepTimeoutMs: 20 },
    evaluate: () => ({ atBottom: false, height: (height += 1000) }),
    urls: [
      {
        url: 'https://example.invalid/',
        steps: [{ action: 'scroll', maxScrolls: 6, delayMs: 15 }]
      }
    ]
  });
  const report = await f.bot.run();
  assert.equal(report.visits[0].steps[0].outcome, 'passed');
  assert.deepEqual(report.visits[0].steps[0].scroll, { steps: 6, reachedEnd: false });
});

test('missing environment references fail before browser launch and are checked by validate mode', t => {
  const urls = [
    {
      url: 'https://example.invalid/',
      steps: [{ action: 'fill', selector: '#password', value: { env: 'LAB_MISSING' } }]
    }
  ];
  assert.throws(() => resolveJourneyInputs(urls, {}), /Missing journey input/);
  const f = fixture({ urls, launch: async () => assert.fail('must not launch') });
  const directory = temporary(t);
  fs.writeFileSync(path.join(directory, 'config.json'), '{"urlsFile":"data.json"}');
  fs.writeFileSync(path.join(directory, 'data.json'), JSON.stringify({ urls }));
  assert.throws(
    () =>
      loadConfiguration({
        args: ['--config', path.join(directory, 'config.json'), '--validate'],
        env: {}
      }),
    /LAB_MISSING/
  );
  return assert.rejects(f.bot.run(), /LAB_MISSING/);
});

test('fixed waits can exceed interaction timeout and remain interruptible', async () => {
  const controller = new AbortController();
  const f = fixture({
    config: { stepTimeoutMs: 1 },
    urls: [{ url: 'https://example.invalid/', steps: [{ action: 'wait', ms: 60000 }] }],
    navigate() {
      setTimeout(() => controller.abort(), 20);
    }
  });
  const report = await f.bot.run({ signal: controller.signal });
  assert.equal(report.status, 'interrupted');
  assert.equal(report.visits[0].steps[0].outcome, 'interrupted');
});

test('environment values are resolved without mutating caller data and never appear in reports/URLs', async () => {
  const urls = [
    {
      url: 'https://example.invalid/private-secret',
      steps: [{ action: 'fill', selector: '#input', value: { env: 'LAB_SECRET' } }]
    }
  ];
  const f = fixture({ urls, env: { LAB_SECRET: 'private-secret' } });
  const report = await f.bot.run();
  assert.deepEqual(urls[0].steps[0].value, { env: 'LAB_SECRET' });
  assert.ok(!JSON.stringify(report).includes('private-secret'));
  assert.equal(report.visits[0].outcome, 'journey_completed');
});

test('inter-journey spacing applies across pass boundaries without a trailing delay', async () => {
  const f = fixture({ config: { iterations: 2, visitIntervalMs: 40, intervalMs: 30 } });
  const report = await f.bot.run();
  assert.equal(f.starts.length, 2);
  assert.ok(f.starts[1] - f.starts[0] >= 65);
  assert.equal(report.summary.succeeded, 2);
  assert.equal(report.schedule.stopReason, 'iterations_completed');
});

test('scheduled starts wait before browser launch and normalize explicit offsets', async () => {
  const target = Date.now() + 80;
  const f = fixture({ config: { startAt: new Date(target).toISOString() } });
  const report = await f.bot.run();
  assert.ok(Date.parse(report.schedule.activeStartedAt) >= target);
  assert.equal(report.schedule.plannedStartAt, new Date(target).toISOString());
  assert.equal(report.summary.succeeded, 1);
  assert.equal(
    resolveConfig({ cli: { startAt: '2027-01-01T10:00:00+01:00' } }).startAt,
    '2027-01-01T09:00:00.000Z'
  );
});

test('interruption while waiting for a future start does not launch a browser', async () => {
  const controller = new AbortController();
  const f = fixture({
    config: { startAt: new Date(Date.now() + 60000).toISOString() },
    launch: async () => assert.fail('must not launch')
  });
  const running = f.bot.run({ signal: controller.signal });
  await sleep(10);
  controller.abort();
  const report = await running;
  assert.equal(report.schedule.activeStartedAt, null);
  assert.equal(report.schedule.stopReason, 'signal');
  assert.equal(report.summary.interrupted, true);
});

test('duration starts after scheduled waiting and ends the run as a planned stop', async () => {
  const f = fixture({
    config: { startAt: new Date(Date.now() + 60).toISOString(), durationMs: 50 },
    urls: [{ url: 'https://example.invalid/', steps: [{ action: 'wait', ms: 60000 }] }]
  });
  const report = await f.bot.run();
  assert.equal(report.status, 'completed');
  assert.equal(report.schedule.stopReason, 'duration_elapsed');
  assert.equal(report.summary.durationReached, true);
  assert.equal(report.summary.interrupted, false);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.visits[0].outcome, 'duration_limit');
  assert.equal(report.visits[0].steps[0].outcome, 'stopped');
  assert.ok(
    Date.parse(report.schedule.activeStartedAt) >= Date.parse(report.schedule.plannedStartAt)
  );
  assert.equal(f.events.filter(event => event === 'browser.close').length, 1);
});

test('duration cancels pass/visit intervals and does not launch another journey', async () => {
  const f = fixture({ config: { iterations: 0, durationMs: 40, visitIntervalMs: 60000 } });
  const report = await f.bot.run();
  assert.equal(report.summary.succeeded, 1);
  assert.equal(f.pages.length, 1);
  assert.equal(report.schedule.stopReason, 'duration_elapsed');
});

test('normal completion clears the duration timer and external abort listener', async () => {
  const external = new AbortController();
  const metadata = {};
  const schedule = createSchedule({ startAt: null, durationMs: 20 }, external.signal, metadata);
  schedule.start();
  schedule.stopDuration();
  schedule.dispose();
  external.abort();
  await sleep(30);
  assert.equal(schedule.signal.aborted, false);
});

test('strict timestamp and journey validation rejects ambiguous times and malformed actions', () => {
  for (const value of [
    '2027-01-01T10:00:00',
    '2027-02-30T10:00:00Z',
    '2027-01-01T24:00:00Z',
    '2027-00-01T10:00:00Z'
  ]) {
    assert.equal(validTimestamp(value), false);
    assert.throws(() => resolveConfig({ file: { startAt: value } }), /explicit timezone/);
  }
  assert.equal(validTimestamp('2028-02-29T10:00:00Z'), true);
  for (const step of [
    { action: 'evaluate', code: 'anything' },
    { action: 'click', selector: '' },
    { action: 'click', selector: '#x', waitForNavigation: 'true' },
    { action: 'navigate', url: 'javascript:alert(1)' },
    { action: 'fill', selector: '#x', value: { env: 'NOT A NAME' } },
    { action: 'fill', selector: '#x', value: { env: 'LAB_X', extra: 1 } },
    { action: 'wait', ms: 10, selector: '#x' },
    { action: 'wait', ms: 10, timeoutMs: 20 },
    { action: 'scroll', maxScrolls: 0 },
    { action: 'wait', ms: -1 }
  ])
    assert.throws(() => validateUrls([{ url: 'https://example.invalid/', steps: [step] }]));
  assert.throws(() => validateUrls([{ url: 'https://example.invalid/', steps: [] }]));
});

test('CLI resolves scheduling precedence and can clear a configured scheduled start', t => {
  const directory = temporary(t);
  const filename = path.join(directory, 'config.json');
  fs.writeFileSync(
    filename,
    JSON.stringify({ urlsFile: 'data.json', startAt: '2027-01-01T10:00:00Z' })
  );
  fs.writeFileSync(
    path.join(directory, 'data.json'),
    JSON.stringify({ urls: ['https://example.invalid/'] })
  );
  const loaded = loadConfiguration({
    args: [
      '--config',
      filename,
      '--start-at',
      'now',
      '--visit-interval-ms',
      '50',
      '--duration-ms',
      '1000'
    ],
    env: { TRAFFIC_BOT_DURATION_MS: '2000' }
  });
  assert.equal(loaded.config.startAt, null);
  assert.equal(loaded.config.durationMs, 1000);
  assert.equal(loaded.config.visitIntervalMs, 50);
  const result = spawnSync(
    process.execPath,
    [require.resolve('../index'), '--config', filename, '--validate'],
    { encoding: 'utf8', timeout: 5000 }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(directory, 'report.json')), false);
});

test('cleanup failures still fail a run that reached its duration limit', async () => {
  const f = fixture({
    config: { durationMs: 30 },
    urls: [{ url: 'https://example.invalid/', steps: [{ action: 'wait', ms: 60000 }] }],
    browserClose() {
      throw new Error('browser cleanup failed');
    }
  });
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.status, 'failed');
    assert.equal(error.report.summary.durationReached, true);
    assert.equal(error.report.schedule.stopReason, 'error');
    assert.equal(error.report.errors.at(-1).category, 'cleanup_error');
    return true;
  });
});

test('clicks without navigation waits support AJAX journeys', async () => {
  const f = fixture({
    click: async () => {},
    urls: [
      {
        url: 'https://example.invalid/',
        steps: [
          { action: 'click', selector: '#update' },
          { action: 'wait', selector: '#updated' }
        ]
      }
    ]
  });
  const report = await f.bot.run();
  assert.equal(report.visits[0].outcome, 'journey_completed');
  assert.equal(report.visits[0].steps[1].outcome, 'passed');
  assert.equal(report.summary.navigationCompleted, 1);
});

test('timestamp normalization remains valid when an offset crosses the four-digit year range', () => {
  for (const startAt of ['0000-01-01T00:00:00+01:00', '9999-12-31T23:59:59-01:00']) {
    const resolved = resolveConfig({ file: { startAt } });
    assert.equal(validTimestamp(resolved.startAt), true);
    assert.deepEqual(resolveConfig({ file: resolved }), resolved);
  }
});

test('duration expiry during cleanup preserves an earlier journey failure', async () => {
  const f = fixture({
    config: { durationMs: 20 },
    failFill: true,
    pageClose: () => sleep(40),
    urls: [
      {
        url: 'https://example.invalid/',
        steps: [{ action: 'fill', selector: '#input', value: 'sample' }]
      }
    ]
  });
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.status, 'failed');
    assert.equal(error.report.summary.failed, 1);
    assert.equal(error.report.visits[0].error.category, 'journey_step_error');
    return true;
  });
});

test('journey steps resolve root-relative URLs and record scroll evidence', async () => {
  const f = fixture({
    urls: [
      {
        url: 'https://example.invalid/start',
        steps: [
          { action: 'navigate', url: '/next?token=abc' },
          { action: 'scroll', maxScrolls: 5 }
        ]
      }
    ]
  });
  const report = await f.bot.run();
  assert.ok(f.events.includes('navigate:https://example.invalid/next?token=abc'));
  assert.deepEqual(report.visits[0].steps[1].scroll, { steps: 2, reachedEnd: true });
  assert.equal(report.visits[0].scroll, null);
  assert.equal(report.visits[0].finalUrl, 'https://example.invalid/next?token=REDACTED');
});

test('a journey name is reported and plain entries keep the default scroll', async () => {
  const f = fixture({
    urls: [
      'https://example.invalid/plain',
      {
        name: 'Consent',
        url: 'https://example.invalid/consent',
        steps: [{ action: 'wait', ms: 0 }]
      }
    ]
  });
  const report = await f.bot.run();
  assert.equal(report.visits[0].outcome, 'navigation_completed');
  assert.equal(report.visits[0].steps, undefined);
  assert.deepEqual(report.visits[0].scroll, { steps: 2, reachedEnd: true });
  assert.equal(report.visits[1].name, 'Consent');
  assert.equal(report.visits[1].outcome, 'journey_completed');
  assert.equal(report.settings.visitIntervalMs, 0);
  assert.equal(report.schedule.plannedStartAt, null);
});

test('closes only unused launch-time tabs and focuses visible pages', async () => {
  const f = fixture({ config: { headless: false } });
  let closed = false;
  const startup = {
    isClosed: () => closed,
    url: () => 'about:blank',
    async close() {
      closed = true;
      f.events.push('startup.close');
    }
  };
  const other = {
    isClosed: () => false,
    url: () => 'https://example.invalid/kept',
    async close() {
      assert.fail('A startup tab with content must be kept');
    }
  };
  f.browser.pages = async () => [startup, other];
  let focused = 0;
  const newPage = f.browser.newPage;
  f.browser.newPage = async () =>
    Object.assign(await newPage(), {
      async bringToFront() {
        focused++;
      }
    });
  const report = await f.bot.run();
  assert.equal(report.summary.succeeded, 1);
  assert.deepEqual(f.events.slice(0, 4), [
    'launch',
    'shared.page',
    'startup.close',
    'navigate:https://example.invalid/start'
  ]);
  assert.equal(focused, 1);
});

test('a startup tab that cannot close stops the run even with continueOnError', async () => {
  const f = fixture({ config: { continueOnError: true } });
  f.browser.pages = async () => [
    {
      isClosed: () => false,
      url: () => 'about:blank',
      async close() {
        throw new Error('startup close failed');
      }
    }
  ];
  await assert.rejects(f.bot.run(), error => {
    assert.equal(error.report.visits[0].error.category, 'cleanup_error');
    return /startup close failed/.test(error.message);
  });
  assert.deepEqual(f.events, ['launch', 'shared.page', 'page.close', 'browser.close']);
});
