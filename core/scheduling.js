// Scope: bounded, in-process scheduling for authorized lab traffic. No background jobs are created.
// A run can wait for a start time and stop after a duration. Both are cancellations of one
// AbortSignal, so every wait, visit and step that already honors interruption honors them too.
const { setTimeout: sleep } = require('node:timers/promises');

// Node truncates timer delays above this, so long waits are chunked.
const MAX_TIMER = 2147483647;

/** The abort reason when the configured run duration ends: a planned stop, not a failure. */
class DurationLimitError extends Error {
  constructor() {
    super('Configured run duration reached');
    this.name = 'DurationLimitError';
  }
}

/** True when `signal` was aborted because the run duration ended. */
const isDurationLimit = signal => signal?.reason instanceof DurationLimitError;

/**
 * Derive the run's signal from `externalSignal` (Ctrl+C or SIGTERM) plus the duration limit.
 * `metadata` is the report's schedule block; start() records when the duration budget began.
 */
function createSchedule({ startAt, durationMs }, externalSignal, metadata) {
  const controller = new AbortController();
  let timer;
  const forward = () => controller.abort(externalSignal.reason);
  if (externalSignal?.aborted) forward();
  else externalSignal?.addEventListener('abort', forward, { once: true });
  return {
    signal: controller.signal,
    get expired() {
      return isDurationLimit(controller.signal);
    },
    /** Resolves at startAt, at once for null or a past time; rejects when interrupted. */
    async waitForStart() {
      controller.signal.throwIfAborted();
      if (startAt === null) return;
      let remaining;
      while ((remaining = Date.parse(startAt) - Date.now()) > 0) {
        await sleep(Math.min(remaining, MAX_TIMER), undefined, { signal: controller.signal });
      }
    },
    /** Start the duration budget. Browser launch counts against it. */
    start() {
      controller.signal.throwIfAborted();
      metadata.activeStartedAt = new Date().toISOString();
      if (durationMs > 0) {
        metadata.deadlineAt = new Date(Date.now() + durationMs).toISOString();
        // A relative timer is immune to later wall-clock or timezone changes.
        timer = setTimeout(() => controller.abort(new DurationLimitError()), durationMs);
      }
    },
    /** A pacing delay that ends early when the run is interrupted or its duration ends. */
    pause(ms) {
      return sleep(ms, undefined, { signal: controller.signal });
    },
    /** Stop the duration timer so cleanup and the final report are not cut short. */
    stopDuration() {
      clearTimeout(timer);
    },
    dispose() {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', forward);
    }
  };
}

module.exports = { createSchedule, isDurationLimit, DurationLimitError };
