// Scope: the fleet sends traffic only to hosts whose owner proved control by DNS.
// The fleet policy: what every machine obeys. CI validates and signs it; each supervisor
// verifies the signature and validates it again before every batch. This module uses only
// Node built-ins, so it runs on a machine without the rest of the repository.
const crypto = require('node:crypto');

const POLICY_VERSION = 1;
/** No policy can raise a region above this, even if a bad value is signed. */
const HARD_MAX_VISITS_PER_HOUR = 120;
/** The sum of all enabled regions' rates, checked in CI. */
const GLOBAL_VISITS_PER_HOUR = 600;
/** An enabled policy must expire within this many days of signing: the dead man's switch. */
const MAX_EXPIRY_DAYS = 15;
const DAY_MS = 86400000;
const IMAGE = /^ghcr\.io\/[a-z0-9._-]+\/[a-z0-9._-]+@sha256:[a-f0-9]{64}$/;
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const REGION = /^[a-z]{2}-[a-z]+(?:-\d)?$/;
const TOKEN = /^traffic-bot-verification=[A-Za-z0-9_-]{16,64}$/;
const MARKER_TEXT = /^[\x21-\x7e](?:[\x20-\x7e]{0,254}[\x21-\x7e])?$/;
/** Bot settings the supervisor sets itself; a policy cannot override them. */
const SUPERVISOR_SETTINGS = [
  'iterations',
  'durationMs',
  'startAt',
  'maxVisitsPerHour',
  'allowedHosts',
  'markerHeader',
  'userAgentSuffix',
  'continueOnError',
  'reportFile',
  'urlsFile',
  'executablePath',
  'browserArgs',
  'sandbox',
  'acceptInsecureCerts',
  'headless',
  'devtools',
  'debug',
  'logging'
];
const TOP_LEVEL = [
  'policyVersion',
  'serial',
  'enabled',
  'expiresAt',
  'image',
  'domains',
  'allowedHosts',
  'marker',
  'visitsPerHour',
  'hourlyFactors',
  'batchMinutes',
  'bot',
  'defaultSteps',
  'urls',
  'regions'
];

class PolicyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PolicyError';
  }
}

function fail(message) {
  throw new PolicyError(message);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function onlyKeys(value, keys, label) {
  if (!isObject(value)) fail(`${label} must be an object`);
  const extra = Object.keys(value).find(key => !keys.includes(key));
  if (extra) fail(`${label}: unknown setting ${extra}`);
}

function rate(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > HARD_MAX_VISITS_PER_HOUR)
    fail(`${label} must be an integer between 0 and ${HARD_MAX_VISITS_PER_HOUR}`);
}

function timestamp(value, label) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    fail(`${label} must be a UTC timestamp such as 2027-01-15T00:00:00Z`);
  return Date.parse(value);
}

/** Whether `host` is a domain in `domains` or a subdomain of one. */
function coveredBy(host, domains) {
  return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
}

function urlHost(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`${label} must be an absolute HTTPS URL`);
  }
  if (url.protocol !== 'https:' || url.username || url.password)
    fail(`${label} must be an absolute HTTPS URL without credentials`);
  return url.hostname;
}

/**
 * Validate a parsed policy and return it frozen. `now` (milliseconds) is used for the
 * expiry checks; `signing` adds the checks that only make sense when the policy is signed:
 * an enabled policy must expire within MAX_EXPIRY_DAYS and the regions must fit the
 * global budget. Journey steps and success criteria are checked by the bot itself.
 */
function validatePolicy(policy, { now = Date.now(), signing = false } = {}) {
  onlyKeys(policy, TOP_LEVEL, 'policy');
  if (policy.policyVersion !== POLICY_VERSION) fail(`policyVersion must be ${POLICY_VERSION}`);
  if (!Number.isSafeInteger(policy.serial) || policy.serial < 1)
    fail('serial must be a positive integer that grows with every change');
  if (typeof policy.enabled !== 'boolean') fail('enabled must be a boolean');
  const expiresAt = timestamp(policy.expiresAt, 'expiresAt');
  if (policy.enabled) {
    if (expiresAt <= now) fail('expiresAt is in the past');
    if (signing && expiresAt > now + MAX_EXPIRY_DAYS * DAY_MS)
      fail(`expiresAt must be at most ${MAX_EXPIRY_DAYS} days ahead`);
    if (typeof policy.image !== 'string' || !IMAGE.test(policy.image))
      fail('image must be a ghcr.io image pinned by digest (name@sha256:...)');
  } else if (
    policy.image !== null &&
    (typeof policy.image !== 'string' || !IMAGE.test(policy.image))
  )
    fail('image must be a ghcr.io image pinned by digest, or null');

  onlyKeys(policy.domains, Object.keys(policy.domains ?? {}), 'domains');
  const domains = Object.keys(policy.domains);
  if (domains.length === 0) fail('domains must name at least one verified domain');
  for (const [domain, token] of Object.entries(policy.domains)) {
    if (!HOST.test(domain)) fail(`domains: ${domain} is not a lowercase domain name`);
    if (typeof token !== 'string' || !TOKEN.test(token))
      fail(`domains.${domain} must be traffic-bot-verification=<16 to 64 letters or digits>`);
  }
  if (
    !Array.isArray(policy.allowedHosts) ||
    policy.allowedHosts.length === 0 ||
    new Set(policy.allowedHosts).size !== policy.allowedHosts.length
  )
    fail('allowedHosts must be a non-empty list of distinct hosts');
  for (const host of policy.allowedHosts) {
    if (typeof host !== 'string' || !HOST.test(host))
      fail(`allowedHosts: ${host} is not a lowercase host name`);
    if (!coveredBy(host, domains)) fail(`allowedHosts: ${host} is not under a verified domain`);
  }

  onlyKeys(policy.marker, ['header', 'userAgentSuffix'], 'marker');
  const header = policy.marker.header;
  if (
    typeof header !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,63}:/.test(header) ||
    !MARKER_TEXT.test(header.slice(header.indexOf(':') + 1).trim())
  )
    fail('marker.header must be "Name: value" in visible ASCII');
  if (
    typeof policy.marker.userAgentSuffix !== 'string' ||
    !MARKER_TEXT.test(policy.marker.userAgentSuffix)
  )
    fail('marker.userAgentSuffix must be 1 to 256 visible ASCII characters');

  rate(policy.visitsPerHour, 'visitsPerHour');
  if (
    !Array.isArray(policy.hourlyFactors) ||
    policy.hourlyFactors.length !== 24 ||
    policy.hourlyFactors.some(factor => typeof factor !== 'number' || !(factor >= 0 && factor <= 2))
  )
    fail('hourlyFactors must be 24 numbers from 0 to 2, one per local hour');
  if (!Number.isInteger(policy.batchMinutes) || policy.batchMinutes < 1 || policy.batchMinutes > 30)
    fail('batchMinutes must be an integer between 1 and 30');

  if (!isObject(policy.bot)) fail('bot must be an object of bot settings');
  const owned = Object.keys(policy.bot).find(key => SUPERVISOR_SETTINGS.includes(key));
  if (owned) fail(`bot.${owned} is set by the supervisor and cannot be in the policy`);
  if (policy.defaultSteps !== undefined && !Array.isArray(policy.defaultSteps))
    fail('defaultSteps must be a list of journey steps');

  if (!Array.isArray(policy.urls) || policy.urls.length === 0)
    fail('urls must be a non-empty list');
  policy.urls.forEach((entry, index) => {
    const label = `urls[${index}]`;
    onlyKeys(entry, ['url', 'name', 'weight', 'steps', 'expect'], label);
    const host = urlHost(entry.url, `${label}.url`);
    if (!policy.allowedHosts.includes(host))
      fail(`${label}.url host ${host} is not in allowedHosts`);
    if (
      entry.weight !== undefined &&
      (typeof entry.weight !== 'number' || !(entry.weight > 0 && entry.weight <= 100))
    )
      fail(`${label}.weight must be a number above 0 and at most 100`);
    for (const step of entry.steps ?? policy.defaultSteps ?? []) {
      if (
        isObject(step) &&
        step.action === 'navigate' &&
        typeof step.url === 'string' &&
        !step.url.startsWith('/')
      ) {
        const stepHost = urlHost(step.url, `${label} navigate step`);
        if (!policy.allowedHosts.includes(stepHost))
          fail(`${label} navigate step host ${stepHost} is not in allowedHosts`);
      }
    }
  });

  if (!isObject(policy.regions) || Object.keys(policy.regions).length === 0)
    fail('regions must name at least one region');
  let total = 0;
  for (const [region, settings] of Object.entries(policy.regions)) {
    if (!REGION.test(region)) fail(`regions: ${region} is not a Linode region id`);
    onlyKeys(settings, ['timezone', 'enabled', 'visitsPerHour'], `regions.${region}`);
    try {
      new Intl.DateTimeFormat('en', { timeZone: settings.timezone });
    } catch {
      fail(`regions.${region}.timezone must be an IANA time zone such as Europe/Madrid`);
    }
    if (typeof settings.timezone !== 'string') fail(`regions.${region}.timezone is required`);
    if (settings.enabled !== undefined && typeof settings.enabled !== 'boolean')
      fail(`regions.${region}.enabled must be a boolean`);
    if (settings.visitsPerHour !== undefined)
      rate(settings.visitsPerHour, `regions.${region}.visitsPerHour`);
    if (settings.enabled !== false) total += settings.visitsPerHour ?? policy.visitsPerHour;
  }
  if (signing && total * Math.max(...policy.hourlyFactors) > GLOBAL_VISITS_PER_HOUR)
    fail(
      `regions at their peak hour exceed the global budget of ${GLOBAL_VISITS_PER_HOUR} visits an hour`
    );
  return deepFreeze(structuredClone(policy));
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** The settings that apply to one region, or null when the region must stay idle. */
function regionSettings(policy, region, now = Date.now()) {
  if (!policy?.enabled || Date.parse(policy.expiresAt) <= now) return null;
  const settings = policy.regions[region];
  if (!settings || settings.enabled === false) return null;
  return {
    timezone: settings.timezone,
    visitsPerHour: Math.min(
      settings.visitsPerHour ?? policy.visitsPerHour,
      HARD_MAX_VISITS_PER_HOUR
    )
  };
}

/** Sign the exact policy bytes with an Ed25519 private key (PEM); returns base64. */
function signPolicy(bytes, privateKeyPem) {
  return crypto.sign(null, Buffer.from(bytes), privateKeyPem).toString('base64');
}

/**
 * Verify the signature over the exact bytes, then parse and validate. Throws PolicyError
 * for a bad signature, invalid JSON, or an invalid policy: the caller treats that as
 * enabled: false.
 */
function verifyPolicy(bytes, signature, publicKeyPem, { now = Date.now() } = {}) {
  let valid = false;
  try {
    valid = crypto.verify(
      null,
      Buffer.from(bytes),
      publicKeyPem,
      Buffer.from(String(signature).trim(), 'base64')
    );
  } catch {
    // A malformed key or signature is simply not valid.
  }
  if (!valid) fail('policy signature is not valid');
  let policy;
  try {
    policy = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    fail('policy is not valid JSON');
  }
  return validatePolicy(policy, { now });
}

/** The one object in the bucket that holds the policy and its signature together. */
const POLICY_KEY = 'policy/policy.signed.json';

/**
 * Wrap the exact policy bytes and their signature in one JSON object, so an upload can
 * never pair a new policy with an old signature.
 */
function sealEnvelope(bytes, privateKeyPem) {
  return JSON.stringify({
    policy: Buffer.from(bytes).toString('base64'),
    signature: signPolicy(bytes, privateKeyPem)
  });
}

/** Read an envelope from sealEnvelope; throws PolicyError if it is malformed. */
function openEnvelope(envelope) {
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(envelope).toString('utf8'));
  } catch {
    fail('the signed policy is not valid JSON');
  }
  if (
    !isObject(parsed) ||
    typeof parsed.policy !== 'string' ||
    typeof parsed.signature !== 'string'
  )
    fail('the signed policy must hold policy and signature strings');
  return { bytes: Buffer.from(parsed.policy, 'base64'), signature: parsed.signature };
}

/** A new Ed25519 key pair as PEM strings, for the signing secret and the machines. */
function generateKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' })
  };
}

module.exports = {
  POLICY_VERSION,
  HARD_MAX_VISITS_PER_HOUR,
  GLOBAL_VISITS_PER_HOUR,
  MAX_EXPIRY_DAYS,
  SUPERVISOR_SETTINGS,
  PolicyError,
  coveredBy,
  validatePolicy,
  regionSettings,
  POLICY_KEY,
  signPolicy,
  sealEnvelope,
  openEnvelope,
  verifyPolicy,
  generateKeys
};
