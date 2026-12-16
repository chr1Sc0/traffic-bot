// Scope: lifecycle tests use fake browsers; no traffic is sent to external targets.
const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const Bot = require('../core/runner');
const { CleanupError, RunError } = require('../core/errors');

function assertSummary(report, expected) {
  for (const [key, value] of Object.entries(expected)) assert.equal(report.summary[key], value);
}

function fixture(overrides = {}, config = {}) {
  const events = [];
  const errors = [];
  const browser = {
    async newPage() {
      events.push('newPage');
      return {
        async waitForNetworkIdle() {},
        async goto(url) {
          events.push(url);
        },
        async evaluate() {
          return { atBottom: true, height: 100 };
        },
        async close() {
          events.push('page.close');
        },
        ...overrides.page
      };
    },
    async close() {
      events.push('browser.close');
    },
    ...overrides.browser
  };
  const bot = new Bot({
    config: { waitTime: 0, scrollPauseMs: 0, ...config },
    urls: ['https://example.invalid/a', 'https://example.invalid/b'],
    launch: overrides.launch ?? (async () => browser),
    logger: {
      log() {},
      error(message) {
        errors.push(message);
      }
    }
  });
  return { bot, browser, events, errors };
}

// A deferred launch catches the original bug: run() used to resolve immediately.
test(
  'run remains pending until launch, visits, and cleanup finish',
  { timeout: 5000 },
  async () => {
    let release;
    const f = fixture();
    f.bot.launch = () =>
      new Promise(resolve => {
        release = resolve;
      });
    let finished = false;
    const running = f.bot.run().then(result => {
      finished = true;
      return result;
    });
    // The run writes its checkpoints and passes the schedule before it launches.
    while (!release) await sleep(1);
    assert.equal(finished, false);
    release(f.browser);
    assertSummary(await running, { iterations: 1, succeeded: 2, failed: 0, interrupted: false });
    assert.deepEqual(f.events, [
      'newPage',
      'https://example.invalid/a',
      'page.close',
      'newPage',
      'https://example.invalid/b',
      'page.close',
      'browser.close'
    ]);
  }
);

test('repeats the complete URL list and closes the browser once', { timeout: 5000 }, async () => {
  const f = fixture({}, { iterations: 3 });
  assertSummary(await f.bot.run(), { iterations: 3, succeeded: 6, failed: 0, interrupted: false });
  assert.equal(f.events.filter(event => event === 'browser.close').length, 1);
});

test('launch failure rejects with its original cause', { timeout: 5000 }, async () => {
  const error = new Error('Chrome unavailable');
  const f = fixture({
    launch: async () => {
      throw error;
    }
  });
  await assert.rejects(f.bot.run(), rejection => {
    assert.ok(rejection instanceof RunError);
    assert.equal(rejection.cause, error);
    assert.equal(rejection.message, 'Chrome unavailable');
    assert.equal(rejection.report.status, 'failed');
    return true;
  });
});

test(
  'page creation failure closes the browser and stops further visits',
  { timeout: 5000 },
  async () => {
    const f = fixture({
      browser: {
        async newPage() {
          throw new Error('cannot create page');
        }
      }
    });
    await assert.rejects(f.bot.run(), /Visit failed.*cannot create page/);
    assert.deepEqual(f.events, ['browser.close']);
  }
);

test('navigation failure closes both resources and does not hang', { timeout: 5000 }, async () => {
  const f = fixture({
    page: {
      async goto() {
        throw new Error('navigation timed out');
      }
    }
  });
  await assert.rejects(f.bot.run(), /Visit failed.*navigation timed out/);
  assert.deepEqual(f.events, ['newPage', 'page.close', 'browser.close']);
});

test('scroll failure closes both resources', { timeout: 5000 }, async () => {
  const f = fixture({
    page: {
      async evaluate() {
        throw new Error('execution context destroyed');
      }
    }
  });
  await assert.rejects(f.bot.run(), /execution context destroyed/);
  assert.equal(f.events.at(-2), 'page.close');
  assert.equal(f.events.at(-1), 'browser.close');
});

test(
  'continueOnError records failures and continues through all iterations',
  { timeout: 5000 },
  async () => {
    const f = fixture(
      {
        page: {
          async goto(url) {
            if (url.endsWith('/a')) throw new Error('offline');
          }
        }
      },
      { iterations: 2, continueOnError: true }
    );
    assertSummary(await f.bot.run(), {
      iterations: 2,
      succeeded: 2,
      failed: 2,
      interrupted: false
    });
    assert.equal(f.errors.length, 2);
    assert.match(f.errors[0], /https:\/\/example.invalid\/a: offline/);
    assert.equal(f.events.filter(event => event === 'page.close').length, 4);
  }
);

test(
  'preserves the visit error when page and browser cleanup also fail',
  { timeout: 5000 },
  async () => {
    const f = fixture({
      page: {
        async goto() {
          throw new Error('navigation failed');
        },
        async close() {
          throw new Error('page close failed');
        }
      },
      browser: {
        async close() {
          throw new Error('browser close failed');
        }
      }
    });
    await assert.rejects(f.bot.run(), error => {
      assert.match(error.message, /navigation failed/);
      assert.match(error.message, /page close failed/);
      assert.match(error.message, /browser close failed/);
      return true;
    });
  }
);

test('browser cleanup failure fails an otherwise successful run', { timeout: 5000 }, async () => {
  const f = fixture({
    browser: {
      async close() {
        throw new Error('browser close failed');
      }
    }
  });
  await assert.rejects(f.bot.run(), /browser close failed/);
});

test('does not launch if already interrupted', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  controller.abort();
  const f = fixture({
    launch: async () => {
      assert.fail('must not launch');
    }
  });
  assert.equal((await f.bot.run({ signal: controller.signal })).summary.interrupted, true);
});

test(
  'interruption during launch closes the acquired browser without visiting',
  { timeout: 5000 },
  async () => {
    const controller = new AbortController();
    const f = fixture();
    f.bot.launch = async () => {
      controller.abort();
      return f.browser;
    };
    assertSummary(await f.bot.run({ signal: controller.signal }), {
      iterations: 0,
      succeeded: 0,
      failed: 0,
      interrupted: true
    });
    assert.deepEqual(f.events, ['browser.close']);
  }
);

test(
  'interruption during navigation closes the browser once and stops new visits',
  { timeout: 5000 },
  async () => {
    const controller = new AbortController();
    let rejectNavigation;
    const f = fixture({
      page: {
        goto() {
          controller.abort();
          return new Promise((resolve, reject) => {
            rejectNavigation = reject;
          });
        }
      }
    });
    f.browser.close = async () => {
      f.events.push('browser.close');
      // Real Chrome rejects pending navigation when its connection is closed.
      await Promise.resolve();
      rejectNavigation(new Error('browser disconnected'));
    };
    const result = await f.bot.run({ signal: controller.signal });
    assert.equal(result.summary.interrupted, true);
    assert.equal(result.summary.failed, 0);
    assert.equal(f.events.filter(event => event === 'newPage').length, 1);
    assert.equal(f.events.filter(event => event === 'browser.close').length, 1);
  }
);

test('interruption cancels analytics dwell time', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const f = fixture({}, { waitTime: 60000 });
  const running = f.bot.run({ signal: controller.signal });
  // Wait until navigation/scrolling have yielded to the dwell timer.
  await sleep(20);
  controller.abort();
  assert.equal((await running).summary.interrupted, true);
  assert.equal(f.events.filter(event => event === 'newPage').length, 1);
});

test(
  'interruption cancels the interval in unlimited repetition mode',
  { timeout: 5000 },
  async () => {
    const controller = new AbortController();
    const f = fixture({}, { iterations: 0, intervalMs: 60000 });
    const running = f.bot.run({ signal: controller.signal });
    while (f.events.filter(event => event === 'page.close').length < 2) await sleep(1);
    controller.abort();
    const result = await running;
    assert.equal(result.summary.iterations, 1);
    assert.equal(result.summary.interrupted, true);
    assert.equal(f.events.filter(event => event === 'newPage').length, 2);
  }
);

test('waits between iterations but not after the last iteration', { timeout: 5000 }, async () => {
  const f = fixture({}, { iterations: 2, intervalMs: 40 });
  const running = f.bot.run();
  while (f.events.filter(event => event === 'page.close').length < 2) await sleep(1);
  await sleep(10);
  assert.equal(f.events.filter(event => event === 'newPage').length, 2);
  assert.equal((await running).summary.iterations, 2);
});

test(
  'stalled browser cleanup is bounded and kills only its child process',
  { timeout: 5000 },
  async () => {
    let killed;
    const f = fixture(
      {
        browser: {
          close: () => new Promise(() => {}),
          process: () => ({
            kill(signal) {
              killed = signal;
            }
          })
        }
      },
      { shutdownTimeoutMs: 20 }
    );
    await assert.rejects(f.bot.run(), /Browser cleanup exceeded 20 ms/);
    assert.equal(killed, 'SIGKILL');
  }
);

test(
  'stalled page cleanup is bounded and still closes the browser',
  { timeout: 5000 },
  async () => {
    const f = fixture({ page: { close: () => new Promise(() => {}) } }, { shutdownTimeoutMs: 20 });
    await assert.rejects(f.bot.run(), /Page cleanup exceeded 20 ms/);
    assert.equal(f.events.at(-1), 'browser.close');
  }
);

test('rejects invalid execution controls before launching', { timeout: 5000 }, async () => {
  for (const config of [
    { iterations: -1 },
    { iterations: 1.5 },
    { iterations: Infinity },
    { intervalMs: -1 },
    { intervalMs: 2147483648 },
    { continueOnError: 'false' },
    { waitTime: -1 },
    { shutdownTimeoutMs: 0 }
  ]) {
    const f = fixture(
      {
        launch: async () => {
          assert.fail('must not launch');
        }
      },
      config
    );
    await assert.rejects(f.bot.run(), /must be/);
  }
});

test(
  'CLI help succeeds and invalid arguments fail without starting a browser',
  { timeout: 5000 },
  () => {
    const entrypoint = path.join(__dirname, '..', 'index.js');
    const help = spawnSync(process.execPath, [entrypoint, '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /--iterations/);
    for (const args of [['--iterations', '-1'], ['--interval-ms', 'bad'], ['--unknown']]) {
      const result = spawnSync(process.execPath, [entrypoint, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Traffic Bot failed:/);
    }
  }
);

test(
  'CLI returns failure status for continued visit failures and cleanup errors',
  { timeout: 5000 },
  () => {
    const appPath = require.resolve('../core/runner');
    const entrypoint = require.resolve('../index');
    for (const body of [
      'return { summary: { iterations: 1, succeeded: 1, failed: 1, interrupted: false, navigationCompleted: 1, criteriaSatisfied: 0 } };',
      "throw new Error('browser cleanup failed');"
    ]) {
      const source = `require.cache[${JSON.stringify(appPath)}] = { exports: class {
      async run() { ${body} }
    } }; require(${JSON.stringify(entrypoint)});`;
      const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stdout + result.stderr, /1 failed|browser cleanup failed/);
    }
  }
);

test(
  'CLI turns SIGINT and SIGTERM into cancellation and conventional exit codes',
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
    for (const [signal, status] of [
      ['SIGINT', 130],
      ['SIGTERM', 143]
    ]) {
      // The runner's cancellation behavior is tested above; this exercises real OS
      // signals against the CLI without launching a browser or visiting a website.
      const source = `require.cache[${JSON.stringify(appPath)}] = { exports: class {
      async run({ signal }) {
        const keepAlive = setInterval(() => {}, 1000);
        setTimeout(() => process.kill(process.pid, ${JSON.stringify(signal)}), 10);
        await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
        clearInterval(keepAlive);
        return { summary: { iterations: 0, succeeded: 0, failed: 0, interrupted: true, navigationCompleted: 0, criteriaSatisfied: 0 } };
      }
    } }; require(${JSON.stringify(entrypoint)});`;
      const result = spawnSync(process.execPath, ['-e', source], {
        encoding: 'utf8',
        timeout: 5000
      });
      assert.equal(result.status, status, result.stderr);
      assert.match(result.stdout, /interrupted/);
      assert.match(result.stderr, new RegExp(`Received ${signal}`));
    }
  }
);

test(
  'CLI tolerates plugin TargetCloseError rejections only after a stop',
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
    // Mimics the stealth plugin: a page-setup call rejects after the browser closes, unawaited.
    const run = (afterAbort, name) => {
      const source = `require.cache[${JSON.stringify(appPath)}] = { exports: class {
      async run({ signal }) {
        const keepAlive = setInterval(() => {}, 1000);
        const reject = () => { const error = new Error('Protocol error: Target closed'); error.name = ${JSON.stringify(name)};
          Promise.reject(error); };
        if (${afterAbort}) setTimeout(() => process.kill(process.pid, 'SIGTERM'), 10);
        else reject();
        await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
        reject();
        // A late rejection can also arrive after run() settles.
        setTimeout(reject, 20);
        clearInterval(keepAlive);
        return { summary: { iterations: 0, succeeded: 0, failed: 0, interrupted: true, navigationCompleted: 0, criteriaSatisfied: 0 } };
      }
    } }; require(${JSON.stringify(entrypoint)});`;
      return spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', timeout: 5000 });
    };
    const stopped = run(true, 'TargetCloseError');
    assert.equal(stopped.status, 143, stopped.stderr);
    const unrelated = run(true, 'Error');
    assert.notEqual(unrelated.status, 143);
    assert.notEqual(unrelated.status, 0);
    const beforeStop = run(false, 'TargetCloseError');
    assert.notEqual(beforeStop.status, 0);
    assert.match(beforeStop.stderr, /TargetCloseError/);
  }
);

test(
  'cleanup failures stop the run even when continueOnError is enabled',
  { timeout: 5000 },
  async () => {
    const f = fixture(
      {
        page: {
          async close() {
            throw new Error('page close failed');
          }
        }
      },
      { iterations: 3, continueOnError: true }
    );
    await assert.rejects(f.bot.run(), /page close failed/);
    assert.equal(f.events.filter(event => event === 'newPage').length, 1);
    assert.equal(f.events.at(-1), 'browser.close');
  }
);

test('failed browser close attempts to kill the owned process', { timeout: 5000 }, async () => {
  let killed;
  const f = fixture({
    browser: {
      async close() {
        throw new Error('transport failed during close');
      },
      process: () => ({
        kill(signal) {
          killed = signal;
        }
      })
    }
  });
  await assert.rejects(f.bot.run(), /transport failed during close/);
  assert.equal(killed, 'SIGKILL');
});

test('visit returns failed visits as data instead of throwing', { timeout: 5000 }, async () => {
  const navigationError = new Error('offline');
  const f = fixture({
    page: {
      async goto() {
        throw navigationError;
      }
    }
  });
  const { result, failure, fatal } = await f.bot.visit(f.browser, 'https://example.invalid/a');
  assert.equal(result.outcome, 'error');
  assert.deepEqual(result.error, { category: 'navigation_error', message: 'offline' });
  assert.equal(result.navigationCompleted, false);
  assert.equal(failure, navigationError);
  assert.equal(fatal, false);
  assert.ok(!Object.hasOwn(result, 'fatal'));
  assert.deepEqual(f.events, ['newPage', 'page.close']);
});

test('visit returns successful visits with a null error', { timeout: 5000 }, async () => {
  const f = fixture();
  const visit = await f.bot.visit(f.browser, 'https://example.invalid/a');
  assert.equal(visit.result.outcome, 'navigation_completed');
  assert.equal(visit.result.error, null);
  assert.equal(visit.failure, undefined);
  assert.equal(visit.fatal, false);
});

test('visit returns unmet criteria as data without an error cause', { timeout: 5000 }, async () => {
  const f = fixture({ page: { goto: async () => ({ status: () => 200 }) } });
  const visit = await f.bot.visit(f.browser, {
    url: 'https://example.invalid/a',
    expect: { status: 403 }
  });
  assert.equal(visit.result.outcome, 'criteria_failed');
  assert.deepEqual(visit.result.error, {
    category: 'criteria_failed',
    message: 'Success criteria were not satisfied'
  });
  assert.equal(visit.failure, undefined);
  assert.equal(visit.fatal, false);
});

test('visit marks cleanup failures as fatal', { timeout: 5000 }, async () => {
  const f = fixture({
    page: {
      async close() {
        throw new Error('page close failed');
      }
    }
  });
  const visit = await f.bot.visit(f.browser, 'https://example.invalid/a');
  assert.equal(visit.result.outcome, 'error');
  assert.equal(visit.result.error.category, 'cleanup_error');
  assert.ok(visit.failure instanceof CleanupError);
  assert.equal(visit.fatal, true);
});

test('visit reports interruption as data', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  controller.abort();
  const f = fixture();
  const visit = await f.bot.visit(f.browser, 'https://example.invalid/a', controller.signal);
  assert.equal(visit.result.outcome, 'interrupted');
  assert.equal(visit.result.error.category, 'interrupted');
  assert.equal(visit.fatal, false);
  assert.deepEqual(f.events, []);
});
