// Scope: the supervisor loop with an in-memory bucket and a fake Docker; no containers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Supervisor } = require('../supervisor');
const { POLICY_KEY, generateKeys } = require('../policy');
const { KEYS, DIGEST, NOW, policy, seal, memoryStorage } = require('./helpers');

/** A fake Docker. Each run writes a report and exits when `finish` is called or on stop. */
function fakeDocker({ autoFinish = true, report } = {}) {
  const docker = { runs: [], stops: 0, pulls: [], removed: 0 };
  docker.pull = async image => {
    docker.pulls.push(image);
    return true;
  };
  docker.removeStale = async () => {
    docker.removed++;
  };
  docker.run = spec => {
    const runId = `run-${docker.runs.length}`;
    let finish;
    const done = new Promise(resolve => {
      finish = code => {
        const body = report ?? {
          runId,
          startedAt: new Date(NOW).toISOString(),
          visits: [
            { startedAt: new Date(NOW - 1000).toISOString(), error: null },
            {
              startedAt: new Date(NOW - 500).toISOString(),
              error: { category: 'navigation_error' }
            },
            { startedAt: new Date(NOW - 100).toISOString(), error: { category: 'duration_limit' } }
          ]
        };
        fs.writeFileSync(path.join(spec.reportsDir, 'run.json'), JSON.stringify(body));
        resolve(code);
      };
    });
    const config = JSON.parse(fs.readFileSync(path.join(spec.batchDir, 'config.json'), 'utf8'));
    docker.runs.push({ spec, config, finish });
    if (autoFinish) setImmediate(() => finish(0));
    return { done };
  };
  docker.stop = async () => {
    docker.stops++;
    docker.runs.at(-1).finish(143);
  };
  return docker;
}

function setup(t, { storage, docker = fakeDocker(), onWait, publicKey = KEYS.publicKey } = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-bot-supervisor-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const controller = new AbortController();
  let waits = 0;
  const logs = [];
  const supervisor = new Supervisor({
    region: 'es-mad',
    storage,
    docker,
    publicKey,
    stateDir,
    now: () => NOW,
    random: () => 0.5,
    logger: { log: line => logs.push(line), error: line => logs.push(line) },
    freeMemory: () => 1024,
    wait: async () => {
      await new Promise(resolve => setImmediate(resolve));
      waits++;
      await onWait?.(waits, { controller, supervisor, docker });
      if (waits > 50) controller.abort();
    }
  });
  return { supervisor, controller, docker, stateDir, logs, storage };
}

const heartbeat = storage => JSON.parse(storage.store.get('heartbeats/es-mad.json').toString());

test('a disabled policy runs nothing and reports stopped', async t => {
  const storage = memoryStorage({ [POLICY_KEY]: seal(policy({ enabled: false })) });
  const { supervisor, controller, docker } = setup(t, {
    storage,
    onWait: waits => waits === 2 && controller.abort()
  });
  await supervisor.run(controller.signal);
  assert.equal(docker.runs.length, 0);
  assert.equal(docker.removed, 1);
  assert.equal(heartbeat(storage).state, 'stopped');
  assert.equal(heartbeat(storage).policySerial, 5);
});

test('an enabled policy runs batches and uploads reports and heartbeats', async t => {
  const storage = memoryStorage({ [POLICY_KEY]: seal(policy()) });
  const docker = fakeDocker();
  const { supervisor, controller, stateDir } = setup(t, { storage, docker });
  // Stop the supervisor once the second batch has started.
  const run = docker.run;
  docker.run = spec => {
    const handle = run(spec);
    if (docker.runs.length === 2) controller.abort();
    return handle;
  };
  await supervisor.run(controller.signal);
  assert.equal(docker.runs.length, 2);
  assert.deepEqual(docker.pulls, [DIGEST]);
  const { config } = docker.runs[0];
  assert.equal(config.markerHeader, 'X-Synthetic-Traffic: traffic-bot; region=es-mad');
  assert.equal(config.maxVisitsPerHour, 30);
  assert.equal(config.startAt, null);
  assert.ok(storage.store.has('reports/es-mad/2027-01-15/run-0.json'));
  // The second batch starts one random gap after the first batch's last visit.
  // Rounded up to a whole second.
  assert.equal(docker.runs[1].config.startAt, '2027-01-15T12:02:00.000Z');
  const beat = heartbeat(storage);
  assert.equal(beat.state, 'stopped');
  assert.equal(beat.visitsLastHour, 4);
  assert.equal(beat.failuresLastHour, 2);
  assert.equal(beat.freeMemoryBytes, 1024);
  const saved = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'));
  assert.equal(saved.highestSerial, 5);
  assert.equal(saved.lastVisitAt, NOW - 100);
});

test('disabling the policy stops a running batch at the next poll', async t => {
  const storage = memoryStorage({ [POLICY_KEY]: seal(policy()) });
  const docker = fakeDocker({ autoFinish: false });
  const { supervisor, controller } = setup(t, {
    storage,
    docker,
    onWait: waits => {
      if (waits === 1) storage.store.set(POLICY_KEY, seal(policy({ serial: 6, enabled: false })));
      if (waits === 3) controller.abort();
    }
  });
  await supervisor.run(controller.signal);
  assert.equal(docker.runs.length, 1);
  assert.equal(docker.stops, 1);
  assert.equal(heartbeat(storage).state, 'stopped');
});

test('a new image digest stops the batch so the next one uses it', async t => {
  const storage = memoryStorage({ [POLICY_KEY]: seal(policy()) });
  const docker = fakeDocker({ autoFinish: false });
  const next = `ghcr.io/chr1sc0/traffic-bot@sha256:${'b'.repeat(64)}`;
  const { supervisor, controller } = setup(t, {
    storage,
    docker,
    onWait: waits => {
      if (waits === 1) storage.store.set(POLICY_KEY, seal(policy({ serial: 6, image: next })));
      if (docker.runs.length === 2) controller.abort();
    }
  });
  await supervisor.run(controller.signal);
  assert.equal(docker.stops >= 1, true);
  assert.deepEqual(docker.pulls, [DIGEST, next]);
});

test('a forged, rolled-back or missing policy is treated as disabled', async t => {
  const forged = memoryStorage({ [POLICY_KEY]: seal(policy(), generateKeys().privateKey) });
  const one = setup(t, { storage: forged, onWait: (w, c) => c.controller.abort() });
  await one.supervisor.run(one.controller.signal);
  assert.equal(one.docker.runs.length, 0);
  assert.match(heartbeat(forged).lastError, /signature/);

  const storage = memoryStorage({ [POLICY_KEY]: seal(policy({ serial: 9, enabled: false })) });
  const two = setup(t, {
    storage,
    onWait: waits => {
      if (waits === 1) storage.store.set(POLICY_KEY, seal(policy({ serial: 8 })));
      if (waits === 2) two.controller.abort();
    }
  });
  await two.supervisor.run(two.controller.signal);
  assert.equal(two.docker.runs.length, 0);
  assert.match(heartbeat(storage).lastError, /serial 8 is older than 9/);

  const empty = memoryStorage();
  const three = setup(t, { storage: empty, onWait: (w, c) => c.controller.abort() });
  await three.supervisor.run(three.controller.signal);
  assert.match(heartbeat(empty).lastError, /missing/);
});

test('a network failure keeps the last verified policy, which still expires', async t => {
  const storage = memoryStorage({ [POLICY_KEY]: seal(policy()) });
  const docker = fakeDocker({ autoFinish: false });
  const { supervisor, controller } = setup(t, {
    storage,
    docker,
    onWait: waits => {
      if (waits === 1) storage.failing = true;
      if (waits === 3) controller.abort();
    }
  });
  await supervisor.run(controller.signal);
  // The batch kept running through the outage until the supervisor itself stopped.
  assert.equal(docker.stops, 1);
  assert.match(supervisor.lastError, /network down/);
  assert.equal(supervisor.policy.serial, 5);
});

test('stopping the supervisor stops the running batch', async t => {
  const storage = memoryStorage({ [POLICY_KEY]: seal(policy()) });
  const docker = fakeDocker({ autoFinish: false });
  const { supervisor, controller } = setup(t, { storage, docker });
  const running = supervisor.run(controller.signal);
  while (docker.runs.length === 0) await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await running;
  assert.equal(docker.stops, 1);
  assert.equal(heartbeat(storage).state, 'stopped');
});
