// Scope: guardrail checks use fake browsers and local temporary files only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Bot = require('../core/runner');
const { resolveConfig, resolveSettings } = require('../config/index');
const { parseCli } = require('../config/sources');
const { createPacer, HOUR_MS } = require('../core/pacing');
const { installGuard, HostNotAllowedError } = require('../core/guard');

const HOSTS = ['christianscotti.com', 'www.christianscotti.com'];

/** A fake navigation request; `outcome` records what the guard did with it. */
function request(url, { navigation = true, frame = 'main', headers = {} } = {}) {
  const outcome = {};
  return {
    outcome,
    url: () => url,
    isNavigationRequest: () => navigation,
    frame: () => frame,
    headers: () => ({ 'user-agent': 'Mozilla/5.0 Chrome/131.0', ...headers }),
    async continue(overrides) {
      outcome.action = 'continue';
      outcome.headers = overrides?.headers;
    },
    async abort(reason) {
      outcome.action = 'abort';
      outcome.reason = reason;
    }
  };
}

/** A fake page that sends each navigation, and any redirects, through the guard. */
function fakePage({ redirects = {} } = {}) {
  const page = new EventEmitter();
  page.intercepting = false;
  page.requests = [];
  let current = 'about:blank';
  page.mainFrame = () => 'main';
  page.url = () => current;
  page.setRequestInterception = async value => {
    page.intercepting = value;
  };
  page.send = async (url, options) => {
    const sent = request(url, options);
    page.requests.push(sent);
    if (page.intercepting) await Promise.all(page.listeners('request').map(fn => fn(sent)));
    return sent.outcome;
  };
  page.goto = async url => {
    for (const target of [url, ...(redirects[url] ?? [])]) {
      const outcome = await page.send(target);
      if (outcome.action === 'abort') throw new Error('net::ERR_BLOCKED_BY_CLIENT');
      current = target;
    }
    return { status: () => 200 };
  };
  page.waitForNetworkIdle = async () => {};
  page.evaluate = async () => ({ atBottom: true, height: 100 });
  page.close = async () => {};
  return page;
}

function botWith({ config = {}, urls, page = fakePage(), random } = {}) {
  const browser = {
    newPage: async () => page,
    createBrowserContext: async () => ({ newPage: async () => page, close: async () => {} }),
    version: async () => 'Chrome/test',
    userAgent: async () => 'Mozilla/5.0 HeadlessChrome/131.0',
    close: async () => {}
  };
  const bot = new Bot({
    config: { waitTime: 0, scrollPauseMs: 0, networkIdleTimeoutMs: 0, ...config },
    urls,
    random,
    launch: async () => browser,
    logger: { log() {}, error() {} }
  });
  return { bot, page };
}

test('guardrail settings validate hosts, marker text, and the hourly cap', () => {
  const config = resolveConfig({
    file: {
      allowedHosts: HOSTS,
      markerHeader: 'X-Synthetic-Traffic: traffic-bot; region=eu-central',
      userAgentSuffix: 'TrafficBot/2.2 (+https://christianscotti.com/bot)',
      maxVisitsPerHour: 30
    }
  });
  assert.deepEqual(config.allowedHosts, HOSTS);
  assert.equal(config.maxVisitsPerHour, 30);
  const defaults = resolveConfig();
  assert.deepEqual(defaults.allowedHosts, []);
  assert.equal(defaults.markerHeader, null);
  assert.equal(defaults.userAgentSuffix, null);
  assert.equal(defaults.maxVisitsPerHour, 0);
  for (const [file, message] of [
    [{ allowedHosts: ['Christianscotti.com'] }, /distinct lowercase host names/],
    [{ allowedHosts: ['https://christianscotti.com'] }, /distinct lowercase host names/],
    [{ allowedHosts: [HOSTS[0], HOSTS[0]] }, /distinct/],
    [{ allowedHosts: 'christianscotti.com' }, /array/],
    [{ markerHeader: 'no separator' }, /"Name: value"/],
    [{ markerHeader: 'X Bad: value' }, /"Name: value"/],
    [{ markerHeader: 'X-Ok: line\r\nInjected: 1' }, /"Name: value"/],
    [{ markerHeader: 'Cookie: a=b' }, /must not replace the Cookie header/],
    [{ userAgentSuffix: '' }, /visible ASCII/],
    [{ userAgentSuffix: 'TrafficBot\n' }, /visible ASCII/],
    [{ userAgentSuffix: 'x'.repeat(257) }, /visible ASCII/],
    [{ maxVisitsPerHour: 3601 }, /between 0 and 3600/]
  ])
    assert.throws(() => resolveConfig({ file }), message);
});

test('allowed hosts come from repeated CLI flags or a JSON environment value', () => {
  const { cli } = parseCli(['--allowed-host', HOSTS[0], '--allowed-host', HOSTS[1]]);
  assert.deepEqual(resolveConfig({ cli }).allowedHosts, HOSTS);
  const env = { TRAFFIC_BOT_ALLOWED_HOSTS: JSON.stringify(HOSTS) };
  assert.deepEqual(resolveConfig({ env }).allowedHosts, HOSTS);
  assert.throws(
    () => resolveConfig({ env: { TRAFFIC_BOT_ALLOWED_HOSTS: HOSTS[0] } }),
    /must be a JSON array/
  );
});

test('a URL list outside allowedHosts is refused before any browser starts', async () => {
  const config = { allowedHosts: HOSTS };
  assert.doesNotThrow(() =>
    resolveSettings({
      config,
      urls: [
        'https://christianscotti.com/',
        {
          url: 'https://www.christianscotti.com/about',
          steps: [
            { action: 'navigate', url: '/blog' },
            { action: 'navigate', url: 'https://christianscotti.com/contact' }
          ]
        }
      ]
    })
  );
  assert.throws(
    () => resolveSettings({ config, urls: ['https://christianscotti.eu/'] }),
    /data\.urls\[0\] host christianscotti\.eu is not in allowedHosts/
  );
  assert.throws(
    () =>
      resolveSettings({
        config,
        urls: [
          {
            url: 'https://christianscotti.com/',
            steps: [{ action: 'navigate', url: 'https://example.com/' }]
          }
        ]
      }),
    /data\.urls\[0\]\.steps\[0\]\.url host example\.com/
  );
  let launched = false;
  const bot = new Bot({
    config,
    urls: ['https://example.com/'],
    launch: async () => {
      launched = true;
    }
  });
  await assert.rejects(bot.run(), /not in allowedHosts/);
  assert.equal(launched, false);
});

test('the guard marks page navigations only and blocks hosts outside the list', async () => {
  const page = fakePage();
  const config = resolveConfig({
    file: {
      allowedHosts: HOSTS,
      markerHeader: 'X-Synthetic-Traffic: traffic-bot; region=eu-central',
      userAgentSuffix: 'TrafficBot/2.2'
    }
  });
  const guard = await installGuard(page, config, { runId: 'run-1' });
  assert.equal(page.intercepting, true);

  const allowed = await page.send('https://christianscotti.com/');
  assert.equal(allowed.action, 'continue');
  assert.equal(allowed.headers['x-synthetic-traffic'], 'traffic-bot; region=eu-central; run=run-1');
  assert.equal(allowed.headers['user-agent'], 'Mozilla/5.0 Chrome/131.0 TrafficBot/2.2');

  // A redirect hop can carry the already marked User-Agent; it is not marked twice.
  const again = await page.send('https://www.christianscotti.com/', {
    headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0 TrafficBot/2.2' }
  });
  assert.equal(again.headers['user-agent'], 'Mozilla/5.0 Chrome/131.0 TrafficBot/2.2');

  // Subresources and frames are untouched, so cross-origin requests need no preflight.
  for (const sent of [
    await page.send('https://www.googletagmanager.com/gtag/js', { navigation: false }),
    await page.send('https://www.youtube.com/embed/x', { frame: 'child' })
  ]) {
    assert.equal(sent.action, 'continue');
    assert.equal(sent.headers, undefined);
  }
  assert.equal(guard.violation, null);

  const blocked = await page.send('https://example.com/phish');
  assert.deepEqual(blocked, { action: 'abort', reason: 'blockedbyclient' });
  assert.ok(guard.violation instanceof HostNotAllowedError);
  assert.equal(guard.violation.category, 'host_not_allowed');
  assert.match(guard.violation.message, /example\.com/);
});

test('the guard stays off when no guardrail is configured', async () => {
  const page = fakePage();
  const guard = await installGuard(page, resolveConfig(), {});
  assert.equal(page.intercepting, false);
  assert.equal(page.listenerCount('request'), 0);
  assert.equal(guard.violation, null);
});

test('a redirect off the allowlist fails the visit with host_not_allowed', async () => {
  const page = fakePage({
    redirects: { 'https://christianscotti.com/go': ['https://example.com/landing'] }
  });
  const { bot } = botWith({
    config: { allowedHosts: HOSTS, continueOnError: true },
    urls: ['https://christianscotti.com/go', 'https://christianscotti.com/'],
    page
  });
  const report = await bot.run();
  assert.equal(report.visits[0].outcome, 'error');
  assert.equal(report.visits[0].error.category, 'host_not_allowed');
  assert.equal(report.visits[1].outcome, 'navigation_completed');
  assert.equal(report.summary.failed, 1);
  assert.deepEqual(report.settings.allowedHosts, HOSTS);
});

test('a script redirect off the allowlist without an awaited navigation still fails', async () => {
  const page = fakePage();
  page.evaluate = async () => {
    await page.send('https://example.com/elsewhere');
    return { atBottom: true, height: 100 };
  };
  const { bot } = botWith({
    config: { allowedHosts: HOSTS },
    urls: ['https://christianscotti.com/'],
    page
  });
  await assert.rejects(bot.run(), error => {
    assert.equal(error.report.visits[0].error.category, 'host_not_allowed');
    return true;
  });
});

test('the run passes its id to the marker and falls back to the browser User-Agent', async () => {
  const page = fakePage();
  const original = page.send;
  page.send = (url, options) => original(url, { ...options, headers: { 'user-agent': '' } });
  const { bot } = botWith({
    config: { markerHeader: 'X-Synthetic-Traffic: traffic-bot', userAgentSuffix: 'TrafficBot/2.2' },
    urls: ['https://christianscotti.com/'],
    page
  });
  const report = await bot.run();
  const { headers } = page.requests[0].outcome;
  assert.equal(headers['x-synthetic-traffic'], `traffic-bot; run=${report.runId}`);
  assert.equal(headers['user-agent'], 'Mozilla/5.0 Chrome/131.0 TrafficBot/2.2');
  assert.equal(report.settings.markerHeader, 'X-Synthetic-Traffic: traffic-bot');
});

test('the pacer draws gaps between half and one and a half times the mean', () => {
  let clock = 0;
  const now = () => clock;
  const low = createPacer({ maxVisitsPerHour: 30, random: () => 0, now });
  assert.equal(low.delay(), 0);
  low.started();
  assert.equal(low.delay(), 60000);
  const high = createPacer({ maxVisitsPerHour: 30, random: () => 0.999999, now });
  high.started();
  assert.equal(high.delay(), 180000);
  // Time already spent on the visit counts toward the gap.
  clock = 50000;
  assert.equal(low.delay(), 10000);
  // visitIntervalMs is a floor.
  const floor = createPacer({
    maxVisitsPerHour: 30,
    visitIntervalMs: 200000,
    random: () => 0,
    now
  });
  floor.started();
  assert.equal(floor.delay(), 200000);
  // Without a cap, only visitIntervalMs applies.
  const plain = createPacer({ visitIntervalMs: 40, now });
  assert.equal(plain.delay(), 0);
  plain.started();
  plain.started();
  assert.equal(plain.delay(), 40);
});

test('the sliding window never lets more than N visits start in an hour', () => {
  let clock = 0;
  const pacer = createPacer({ maxVisitsPerHour: 4, random: () => 0, now: () => clock });
  const starts = [];
  for (let visit = 0; visit < 40; visit++) {
    clock += pacer.delay();
    starts.push(clock);
    pacer.started();
    clock += 1000;
  }
  for (const start of starts) {
    const inWindow = starts.filter(other => other >= start && other < start + HOUR_MS);
    assert.ok(inWindow.length <= 4, `${inWindow.length} starts within an hour of ${start}`);
  }
  // With random 0 the gaps alone would allow 8 an hour; the window holds it at 4.
  assert.ok(starts.at(-1) >= 9 * HOUR_MS);
});

test('the runner waits the paced gap between visits', async () => {
  const { bot, page } = botWith({
    config: { maxVisitsPerHour: 3600, iterations: 2 },
    urls: ['https://christianscotti.com/'],
    random: () => 0
  });
  const times = [];
  const goto = page.goto;
  page.goto = async url => {
    times.push(performance.now());
    return goto(url);
  };
  const report = await bot.run();
  assert.equal(report.summary.succeeded, 2);
  assert.ok(times[1] - times[0] >= 490, `gap was ${times[1] - times[0]} ms`);
  assert.equal(report.settings.maxVisitsPerHour, 3600);
});
