// Scope: policy validation and signatures; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validatePolicy,
  regionSettings,
  verifyPolicy,
  openEnvelope,
  generateKeys,
  PolicyError,
  HARD_MAX_VISITS_PER_HOUR
} = require('../policy');
const { KEYS, NOW, policy, seal } = require('./helpers');

test('a valid policy is accepted and frozen', () => {
  const valid = validatePolicy(policy(), { now: NOW, signing: true });
  assert.ok(Object.isFrozen(valid.urls[0]));
  assert.equal(valid.serial, 5);
});

test('policy validation rejects unsafe or malformed policies', () => {
  const cases = [
    [{ policyVersion: 2 }, /policyVersion/],
    [{ serial: 0 }, /serial/],
    [{ extra: true }, /unknown setting extra/],
    [{ expiresAt: '2027-01-14T00:00:00Z' }, /in the past/],
    [{ expiresAt: '2027-01-15' }, /UTC timestamp/],
    [{ image: 'ghcr.io/chr1sc0/traffic-bot:latest' }, /pinned by digest/],
    [{ image: `docker.io/x/y@sha256:${'a'.repeat(64)}` }, /pinned by digest/],
    [{ domains: { 'christianscotti.com': 'token' } }, /traffic-bot-verification=/],
    [{ allowedHosts: ['example.com'] }, /not under a verified domain/],
    [{ allowedHosts: ['notchristianscotti.com'] }, /not under a verified domain/],
    [{ allowedHosts: [] }, /non-empty/],
    [{ marker: { header: 'no colon', userAgentSuffix: 'x' } }, /marker.header/],
    [{ visitsPerHour: HARD_MAX_VISITS_PER_HOUR + 1 }, /visitsPerHour/],
    [{ hourlyFactors: [1] }, /hourlyFactors/],
    [{ hourlyFactors: Array(24).fill(3) }, /hourlyFactors/],
    [{ batchMinutes: 60 }, /batchMinutes/],
    [{ bot: { allowedHosts: [] } }, /set by the supervisor/],
    [{ bot: { sandbox: false } }, /set by the supervisor/],
    [{ urls: [{ url: 'http://www.christianscotti.com/' }] }, /HTTPS/],
    [{ urls: [{ url: 'https://example.com/' }] }, /not in allowedHosts/],
    [
      {
        urls: [
          {
            url: 'https://www.christianscotti.com/',
            steps: [{ action: 'navigate', url: 'https://example.com/' }]
          }
        ]
      },
      /navigate step host example.com/
    ],
    [{ urls: [{ url: 'https://www.christianscotti.com/', weight: 0 }] }, /weight/],
    [{ regions: { Madrid: { timezone: 'Europe/Madrid' } } }, /region id/],
    [{ regions: { 'es-mad': { timezone: 'Mars/Olympus' } } }, /IANA time zone/],
    [{ regions: { 'es-mad': {} } }, /timezone is required/]
  ];
  for (const [overrides, message] of cases)
    assert.throws(
      () => validatePolicy(policy(overrides), { now: NOW }),
      message,
      JSON.stringify(overrides)
    );
});

test('signing-time checks bound the expiry and the global budget', () => {
  assert.throws(
    () =>
      validatePolicy(policy({ expiresAt: '2027-02-15T00:00:00Z' }), { now: NOW, signing: true }),
    /at most 15 days/
  );
  assert.doesNotThrow(() =>
    validatePolicy(policy({ expiresAt: '2027-02-15T00:00:00Z' }), { now: NOW })
  );
  const regions = Object.fromEntries(
    Array.from({ length: 6 }, (_, i) => [
      `us-r${'abcdef'[i]}`,
      { timezone: 'UTC', visitsPerHour: 100 }
    ])
  );
  assert.throws(
    () =>
      validatePolicy(policy({ regions, hourlyFactors: Array(24).fill(1.2) }), {
        now: NOW,
        signing: true
      }),
    /global budget/
  );
  // A disabled policy needs no image and no near expiry.
  assert.doesNotThrow(() =>
    validatePolicy(policy({ enabled: false, image: null, expiresAt: '2020-01-01T00:00:00Z' }), {
      now: NOW,
      signing: true
    })
  );
});

test('region settings apply overrides, the hard ceiling, and the off switches', () => {
  const valid = validatePolicy(policy(), { now: NOW });
  assert.deepEqual(regionSettings(valid, 'es-mad', NOW), {
    timezone: 'Europe/Madrid',
    visitsPerHour: 30
  });
  assert.equal(regionSettings(valid, 'us-ord', NOW).visitsPerHour, 10);
  assert.equal(regionSettings(valid, 'jp-tyo-3', NOW), null);
  assert.equal(regionSettings(valid, 'gb-lon', NOW), null);
  assert.equal(regionSettings(valid, 'es-mad', Date.parse('2027-01-20T00:00:00Z')), null);
  assert.equal(
    regionSettings(validatePolicy(policy({ enabled: false }), { now: NOW }), 'es-mad', NOW),
    null
  );
  assert.equal(regionSettings(null, 'es-mad', NOW), null);
});

test('only a policy signed by the fleet key verifies', () => {
  const { bytes, signature } = openEnvelope(seal(policy()));
  assert.equal(verifyPolicy(bytes, signature, KEYS.publicKey, { now: NOW }).serial, 5);
  const other = generateKeys();
  const forged = openEnvelope(seal(policy(), other.privateKey));
  assert.throws(
    () => verifyPolicy(forged.bytes, forged.signature, KEYS.publicKey, { now: NOW }),
    /signature/
  );
  const tampered = Buffer.from(
    bytes.toString('utf8').replace('"visitsPerHour":30', '"visitsPerHour":31')
  );
  assert.throws(() => verifyPolicy(tampered, signature, KEYS.publicKey, { now: NOW }), PolicyError);
  assert.throws(
    () => verifyPolicy(bytes, 'not base64 !!', KEYS.publicKey, { now: NOW }),
    /signature/
  );
  assert.throws(() => openEnvelope(Buffer.from('{"policy":1}')), /policy and signature/);
  assert.throws(() => openEnvelope(Buffer.from('nope')), /not valid JSON/);
});
