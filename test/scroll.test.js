// Scope: scroll tests use fake pages; no traffic is sent to external targets.
const test = require('node:test');
const assert = require('node:assert/strict');
const { scrollPage } = require('../core/scroll');
const { resolveConfig, loadConfiguration } = require('../config/index');
const Bot = require('../core/runner');

// Each evaluate call returns the next page state; the last state repeats.
function fakePage(states) {
  const page = { calls: 0 };
  page.evaluate = async fn => {
    assert.equal(typeof fn, 'function');
    return states[Math.min(page.calls++, states.length - 1)];
  };
  return page;
}

test('stops once the bottom holds still across one pause', async () => {
  const page = fakePage([
    { atBottom: false, height: 3000 },
    { atBottom: true, height: 3000 }
  ]);
  assert.deepEqual(await scrollPage(page, { pauseMs: 0, maxSteps: 100 }), {
    steps: 3,
    reachedEnd: true
  });
});

test('keeps scrolling while lazy content makes the page grow', async () => {
  const page = fakePage([
    { atBottom: true, height: 2000 },
    { atBottom: false, height: 4000 },
    { atBottom: true, height: 4000 },
    { atBottom: false, height: 6000 },
    { atBottom: true, height: 6000 }
  ]);
  assert.deepEqual(await scrollPage(page, { pauseMs: 0, maxSteps: 100 }), {
    steps: 6,
    reachedEnd: true
  });
});

test('a growing bottom is not mistaken for the end', async () => {
  // The page is at the bottom on every step, but content arrives during each pause.
  const page = fakePage([
    { atBottom: true, height: 1000 },
    { atBottom: true, height: 2000 },
    { atBottom: true, height: 3000 },
    { atBottom: true, height: 3000 }
  ]);
  assert.deepEqual(await scrollPage(page, { pauseMs: 0, maxSteps: 100 }), {
    steps: 4,
    reachedEnd: true
  });
});

test('an endless page stops at maxSteps and reports that the end was not reached', async () => {
  let height = 0;
  const page = { evaluate: async () => ({ atBottom: true, height: (height += 1000) }) };
  assert.deepEqual(await scrollPage(page, { pauseMs: 0, maxSteps: 7 }), {
    steps: 7,
    reachedEnd: false
  });
});

test('pauses after each step so the page has time to react', async () => {
  const page = fakePage([
    { atBottom: false, height: 3000 },
    { atBottom: true, height: 3000 }
  ]);
  const started = performance.now();
  await scrollPage(page, { pauseMs: 40, maxSteps: 100 });
  // Three steps with a pause after the first two.
  assert.ok(performance.now() - started >= 75);
});

test('interruption cancels a scroll pause', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const page = fakePage([{ atBottom: false, height: 3000 }]);
  const scrolling = scrollPage(page, { pauseMs: 60000, maxSteps: 100 }, controller.signal);
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(scrolling, { name: 'AbortError' });
});

test('scroll settings are validated and selectable from every source', () => {
  const defaults = resolveConfig();
  assert.equal(defaults.scrollPauseMs, 250);
  assert.equal(defaults.scrollMaxSteps, 100);
  assert.throws(
    () => resolveConfig({ file: { scrollMaxSteps: 0 } }),
    /scrollMaxSteps must be an integer between 1/
  );
  assert.throws(
    () => resolveConfig({ file: { scrollPauseMs: -1 } }),
    /scrollPauseMs must be an integer/
  );
  const config = resolveConfig({
    env: { TRAFFIC_BOT_SCROLL_PAUSE_MS: '500' },
    cli: { scrollMaxSteps: 20 }
  });
  assert.equal(config.scrollPauseMs, 500);
  assert.equal(config.scrollMaxSteps, 20);
  const parsed = loadConfiguration({
    args: ['--scroll-pause-ms', '0', '--scroll-max-steps', '5'],
    env: {}
  });
  assert.equal(parsed.config.scrollPauseMs, 0);
  assert.equal(parsed.config.scrollMaxSteps, 5);
});

test('each visit records scroll evidence and the report records the scroll settings', async () => {
  const page = {
    async goto() {},
    async waitForNetworkIdle() {},
    async close() {},
    evaluate: async () => ({ atBottom: true, height: 100 })
  };
  const report = await new Bot({
    config: { waitTime: 0, scrollPauseMs: 0, scrollMaxSteps: 9 },
    urls: ['https://example.invalid/'],
    launch: async () => ({
      async newPage() {
        return page;
      },
      async close() {}
    })
  }).run();
  assert.deepEqual(report.visits[0].scroll, { steps: 2, reachedEnd: true });
  assert.equal(report.settings.scrollPauseMs, 0);
  assert.equal(report.settings.scrollMaxSteps, 9);
});
