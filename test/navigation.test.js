// Scope: navigation and CLI shutdown tests use fake browsers; no traffic is sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const Bot = require('../core/runner');

function run(waitForNetworkIdle, config = {}) {
  const calls = { goto: [], idle: [] };
  const page = {
    async goto(url, options) {
      calls.goto.push(options);
    },
    async waitForNetworkIdle(options) {
      calls.idle.push(options);
      return waitForNetworkIdle?.(options);
    },
    async evaluate() {
      return { atBottom: true, height: 100 };
    },
    async close() {}
  };
  const bot = new Bot({
    config: { waitTime: 0, scrollPauseMs: 0, ...config },
    urls: ['https://example.invalid/'],
    launch: async () => ({
      async newPage() {
        return page;
      },
      async close() {}
    })
  });
  return { calls, running: bot.run() };
}

test('navigation waits for load only, then a bounded network-idle wait', async () => {
  const { calls, running } = run(undefined, { networkIdleTimeoutMs: 1234 });
  const report = await running;
  assert.equal(calls.goto[0].waitUntil, 'load');
  assert.equal(calls.idle[0].timeout, 1234);
  assert.equal(calls.idle[0].concurrency, 2);
  assert.equal(report.visits[0].networkIdle, true);
  assert.equal(report.settings.networkIdleTimeoutMs, 1234);
});

test('a network that never goes idle does not fail the visit', async () => {
  const { running } = run(() => {
    const error = new Error('Timed out after waiting 5000ms');
    error.name = 'TimeoutError';
    throw error;
  });
  const report = await running;
  assert.equal(report.status, 'completed');
  assert.equal(report.visits[0].outcome, 'navigation_completed');
  assert.equal(report.visits[0].networkIdle, false);
});

test('networkIdleTimeoutMs 0 skips the idle wait', async () => {
  const { calls, running } = run(undefined, { networkIdleTimeoutMs: 0 });
  const report = await running;
  assert.equal(calls.idle.length, 0);
  assert.equal(report.visits[0].networkIdle, null);
});

test('other network-idle errors still fail the visit', async () => {
  const { running } = run(() => {
    throw new Error('Target closed');
  });
  await assert.rejects(running, /Visit failed.*Target closed/);
});

test(
  'a second signal exits at once without waiting for cleanup',
  {
    timeout: 5000,
    skip:
      process.platform === 'win32'
        ? 'Windows process.kill does not deliver POSIX shutdown signals'
        : false
  },
  () => {
    const appPath = require.resolve('../core/runner');
    const entrypoint = require.resolve('../index');
    // The fake runner ignores the abort, like a browser close that hangs.
    const source = `require.cache[${JSON.stringify(appPath)}] = { exports: class {
      async run({ signal }) {
        setInterval(() => {}, 1000);
        setTimeout(() => process.kill(process.pid, 'SIGINT'), 10);
        signal.addEventListener('abort', () => setTimeout(() => process.kill(process.pid, 'SIGINT'), 10));
        await new Promise(() => {});
      }
    } }; require(${JSON.stringify(entrypoint)});`;
    const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', timeout: 4000 });
    assert.equal(result.status, 130, result.stderr);
    assert.match(result.stderr, /Received SIGINT; stopping/);
    assert.match(result.stderr, /Received SIGINT again; exiting now/);
  }
);
