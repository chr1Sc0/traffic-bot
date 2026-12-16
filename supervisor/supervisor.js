// Scope: the fleet sends traffic only to hosts whose owner proved control by DNS.
// The supervisor loop on each machine: read and verify the signed policy every poll, run
// short bounded batches of the bot container, stop a batch when the policy says so, and
// upload heartbeats and reports. There is no control server; the bucket is the only input.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { PolicyError, POLICY_KEY, openEnvelope, verifyPolicy, regionSettings } = require('./policy');
const { planBatch } = require('./batch');

const HOUR_MS = 3600000;
const SUPERVISOR_VERSION = 1;
const State = Object.freeze({
  RUNNING: 'running',
  PAUSED: 'paused',
  STOPPED: 'stopped'
});
const CANCELLED = ['interrupted', 'duration_limit'];

/** A sleep that ends early, without throwing, when `signal` aborts. */
async function sleep(ms, signal) {
  try {
    await delay(ms, undefined, { signal });
  } catch {
    // Aborted: the caller checks the signal.
  }
}

class Supervisor {
  constructor({
    region,
    storage,
    docker,
    publicKey,
    stateDir,
    pollMs = 60000,
    now = () => Date.now(),
    random = Math.random,
    wait = sleep,
    logger = console,
    freeMemory = () => os.freemem()
  }) {
    Object.assign(this, {
      region,
      storage,
      docker,
      publicKey,
      stateDir,
      pollMs,
      now,
      random,
      wait,
      logger,
      freeMemory
    });
    this.batchDir = path.join(stateDir, 'batch');
    this.reportsDir = path.join(stateDir, 'reports');
    this.policy = null;
    this.state = State.STOPPED;
    this.lastError = null;
    this.saved = { highestSerial: 0, lastVisitAt: null };
    this.visits = [];
    this.pulled = new Set();
  }

  async #load() {
    await fs.mkdir(this.batchDir, { recursive: true });
    await fs.mkdir(this.reportsDir, { recursive: true });
    try {
      this.saved = {
        ...this.saved,
        ...JSON.parse(await fs.readFile(path.join(this.stateDir, 'state.json'), 'utf8'))
      };
    } catch {
      // First start: nothing saved yet.
    }
  }

  async #save() {
    const file = path.join(this.stateDir, 'state.json');
    await fs.writeFile(`${file}.tmp`, JSON.stringify(this.saved));
    await fs.rename(`${file}.tmp`, file);
  }

  /**
   * Fetch and verify the policy. A missing, unsigned, invalid, expired or rolled-back
   * policy stops the region. A network failure keeps the last verified policy, which
   * still stops at its own expiry.
   */
  async refresh() {
    let envelope;
    try {
      envelope = await this.storage.get(POLICY_KEY);
    } catch (error) {
      this.lastError = `policy fetch failed: ${error.message}`;
      return this.policy;
    }
    try {
      if (!envelope) throw new PolicyError('the signed policy is missing');
      const { bytes, signature } = openEnvelope(envelope);
      const policy = verifyPolicy(bytes, signature, this.publicKey, { now: this.now() });
      if (policy.serial < this.saved.highestSerial)
        throw new PolicyError(
          `policy serial ${policy.serial} is older than ${this.saved.highestSerial}`
        );
      if (policy.serial > this.saved.highestSerial) {
        this.saved.highestSerial = policy.serial;
        await this.#save();
      }
      if (this.policy?.serial !== policy.serial)
        this.logger.log(`Policy serial ${policy.serial} accepted`);
      this.policy = policy;
      this.lastError = null;
    } catch (error) {
      if (!(error instanceof PolicyError)) throw error;
      if (this.policy || this.lastError !== error.message)
        this.logger.error(`Policy rejected: ${error.message}`);
      this.policy = null;
      this.lastError = error.message;
    }
    return this.policy;
  }

  #recentVisits() {
    const since = this.now() - HOUR_MS;
    this.visits = this.visits.filter(visit => visit.at >= since);
    return this.visits;
  }

  async heartbeat() {
    const recent = this.#recentVisits();
    const body = {
      region: this.region,
      at: new Date(this.now()).toISOString(),
      state: this.state,
      policySerial: this.policy?.serial ?? null,
      image: this.policy?.image ?? null,
      visitsLastHour: recent.length,
      failuresLastHour: recent.filter(visit => visit.failed).length,
      freeMemoryBytes: this.freeMemory(),
      lastError: this.lastError,
      supervisorVersion: SUPERVISOR_VERSION
    };
    try {
      await this.storage.put(`heartbeats/${this.region}.json`, JSON.stringify(body, null, 2));
    } catch (error) {
      this.logger.error(`Heartbeat upload failed: ${error.message}`);
    }
    return body;
  }

  /** Whether a running batch must stop now: the region is off or the image changed. */
  #mustStop(plan) {
    const settings = regionSettings(this.policy, this.region, this.now());
    return !settings || this.policy.image !== plan.image;
  }

  async #collect() {
    const file = path.join(this.reportsDir, 'run.json');
    let report;
    try {
      report = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      this.lastError = 'the batch left no report';
      return null;
    }
    await fs.rm(file, { force: true });
    for (const visit of report.visits ?? []) {
      const at = Date.parse(visit.startedAt);
      if (!Number.isFinite(at)) continue;
      this.saved.lastVisitAt = Math.max(this.saved.lastVisitAt ?? 0, at);
      if (visit.error && CANCELLED.includes(visit.error.category)) continue;
      this.visits.push({ at, failed: visit.error !== null });
    }
    await this.#save();
    const day = String(report.startedAt ?? new Date(this.now()).toISOString()).slice(0, 10);
    try {
      await this.storage.put(
        `reports/${this.region}/${day}/${report.runId}.json`,
        JSON.stringify(report)
      );
    } catch (error) {
      this.lastError = `report upload failed: ${error.message}`;
    }
    return report;
  }

  /** Run one planned batch to its end, polling the policy while it runs. */
  async runBatch(plan, signal) {
    await fs.writeFile(
      path.join(this.batchDir, 'config.json'),
      JSON.stringify(plan.config, null, 2),
      { mode: 0o644 }
    );
    await fs.writeFile(path.join(this.batchDir, 'data.json'), JSON.stringify(plan.data, null, 2), {
      mode: 0o644
    });
    await fs.rm(path.join(this.reportsDir, 'run.json'), { force: true });
    this.state = State.RUNNING;
    const handle = this.docker.run({
      image: plan.image,
      batchDir: this.batchDir,
      reportsDir: this.reportsDir
    });
    let exited = false;
    const done = handle.done.finally(() => {
      exited = true;
    });
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      void this.docker.stop().catch(error => this.logger.error(`Stop failed: ${error.message}`));
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      await this.heartbeat();
      while (!exited) {
        const tick = new AbortController();
        await Promise.race([done, this.wait(this.pollMs, AbortSignal.any([tick.signal, signal]))]);
        tick.abort();
        if (exited || signal.aborted) break;
        await this.refresh();
        if (this.#mustStop(plan)) {
          this.logger.log('Policy no longer allows this batch; stopping it');
          stop();
        }
        await this.heartbeat();
      }
      const code = await done;
      this.logger.log(`Batch exited with code ${code}`);
    } finally {
      signal.removeEventListener('abort', stop);
    }
    return this.#collect();
  }

  /** The main loop, until `signal` aborts. */
  async run(signal) {
    await this.#load();
    await this.docker.removeStale();
    while (!signal.aborted) {
      await this.refresh();
      const plan = planBatch(this.policy, this.region, {
        now: this.now(),
        random: this.random,
        lastVisitAt: this.saved.lastVisitAt
      });
      if (!plan) {
        this.state = regionSettings(this.policy, this.region, this.now())
          ? State.PAUSED
          : State.STOPPED;
        await this.heartbeat();
        await this.wait(this.pollMs, signal);
        continue;
      }
      if (!this.pulled.has(plan.image)) {
        if (!(await this.docker.pull(plan.image))) {
          this.lastError = `could not pull ${plan.image}`;
          this.state = State.STOPPED;
          await this.heartbeat();
          await this.wait(this.pollMs, signal);
          continue;
        }
        this.pulled.add(plan.image);
      }
      await this.runBatch(plan, signal);
    }
    this.state = State.STOPPED;
    await this.heartbeat();
  }
}

module.exports = { Supervisor, State, SUPERVISOR_VERSION, sleep };
