// Scope: the fleet sends traffic only to hosts whose owner proved control by DNS.
// One batch: turn the policy into the config and URL files the bot container already
// understands. The bot enforces the hosts, markers and hourly cap itself; the supervisor
// only chooses the values.
const { regionSettings, HARD_MAX_VISITS_PER_HOUR } = require('./policy');

const HOUR_MS = 3600000;

/** The local hour (0 to 23) in a time zone. */
function localHour(timezone, now) {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    hourCycle: 'h23'
  }).format(new Date(now));
  return Number(hour);
}

/** Pick `count` entries with replacement, each in proportion to its weight. */
function sample(urls, count, random) {
  const total = urls.reduce((sum, entry) => sum + (entry.weight ?? 1), 0);
  return Array.from({ length: count }, () => {
    let point = random() * total;
    for (const entry of urls) {
      point -= entry.weight ?? 1;
      if (point < 0) return entry;
    }
    return urls.at(-1);
  });
}

/** A policy URL entry as the bot's URL file expects it. */
function botEntry(entry, defaultSteps) {
  const steps = entry.steps ?? defaultSteps;
  return {
    url: entry.url,
    ...(entry.name === undefined ? {} : { name: entry.name }),
    ...(steps === undefined ? {} : { steps: structuredClone(steps) }),
    ...(entry.expect === undefined ? {} : { expect: structuredClone(entry.expect) })
  };
}

/**
 * Plan the next batch for `region`, or return null when the region must stay idle now
 * (policy disabled or expired, region disabled, or a zero rate at this local hour).
 * `lastVisitAt` (milliseconds) is the start of the previous batch's last visit: the new
 * batch starts one random gap after it, so batches join without a burst.
 */
function planBatch(
  policy,
  region,
  { now = Date.now(), random = Math.random, lastVisitAt = null } = {}
) {
  const settings = regionSettings(policy, region, now);
  if (!settings) return null;
  const factor = policy.hourlyFactors[localHour(settings.timezone, now)];
  const visitsPerHour = Math.min(
    Math.round(settings.visitsPerHour * factor),
    HARD_MAX_VISITS_PER_HOUR
  );
  if (visitsPerHour === 0) return null;
  const durationMs = policy.batchMinutes * 60000;
  // Enough entries for the batch at the fastest gaps; the bot repeats the list if needed.
  const count = Math.max(1, Math.ceil((visitsPerHour * durationMs * 2) / HOUR_MS));
  let startAt = null;
  if (lastVisitAt !== null) {
    const next = lastVisitAt + (HOUR_MS / visitsPerHour) * (0.5 + random());
    if (next > now) startAt = new Date(Math.ceil(next / 1000) * 1000).toISOString();
  }
  const [name, ...rest] = policy.marker.header.split(':');
  const config = {
    sessionMode: 'isolated',
    ...structuredClone(policy.bot),
    iterations: 0,
    durationMs,
    startAt,
    maxVisitsPerHour: visitsPerHour,
    allowedHosts: [...policy.allowedHosts],
    markerHeader: `${name.trim()}: ${rest.join(':').trim()}; region=${region}`,
    userAgentSuffix: policy.marker.userAgentSuffix,
    continueOnError: true,
    logging: false
  };
  const data = {
    urls: sample(policy.urls, count, random).map(entry => botEntry(entry, policy.defaultSteps))
  };
  return { config, data, visitsPerHour, durationMs, image: policy.image, serial: policy.serial };
}

module.exports = { localHour, sample, planBatch };
