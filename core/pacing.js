// Scope: generate browser traffic only for authorized labs and consented PoCs.
// Visit pacing: a fixed gap (visitIntervalMs) and an hourly cap (maxVisitsPerHour) with
// random gaps, so the visits do not form a regular comb in the analytics.
const HOUR_MS = 3600000;

/**
 * Plans the wait before each visit after the first. With maxVisitsPerHour N, the time from
 * one visit start to the next is drawn uniformly between 0.5 and 1.5 times 3600000/N ms,
 * so the average rate is N an hour when visits are shorter than the gap. A sliding window
 * also keeps the visit starts in any 60 minutes at or below N, whatever the draws were.
 * The wait is never shorter than visitIntervalMs. `random` returns a number in [0, 1);
 * `now` returns milliseconds on a monotonic clock.
 */
function createPacer({
  maxVisitsPerHour = 0,
  visitIntervalMs = 0,
  random = Math.random,
  now = () => performance.now()
} = {}) {
  const starts = [];
  return {
    /** Milliseconds to wait before the next visit; 0 before the first. */
    delay() {
      if (starts.length === 0) return 0;
      if (maxVisitsPerHour === 0) return visitIntervalMs;
      const current = now();
      const gap = (HOUR_MS / maxVisitsPerHour) * (0.5 + random());
      const spacing = starts.at(-1) + gap - current;
      const window =
        starts.length >= maxVisitsPerHour ? starts.at(-maxVisitsPerHour) + HOUR_MS - current : 0;
      return Math.max(visitIntervalMs, Math.ceil(spacing), Math.ceil(window), 0);
    },
    /** Record that a visit starts now. */
    started() {
      starts.push(now());
      // The window needs the last N starts; the gap needs only the last one.
      const keep = Math.max(maxVisitsPerHour, 1);
      if (starts.length > keep) starts.splice(0, starts.length - keep);
    }
  };
}

module.exports = { HOUR_MS, createPacer };
