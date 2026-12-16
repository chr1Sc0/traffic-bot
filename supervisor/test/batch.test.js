// Scope: batch planning from a policy; no browser and no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { validatePolicy } = require('../policy');
const { planBatch, localHour, sample } = require('../batch');
const { resolveConfig, resolveSettings } = require('../../config/index');
const { NOW, DIGEST, policy } = require('./helpers');

const valid = (overrides = {}) => validatePolicy(policy(overrides), { now: NOW });

test('a batch carries the guardrails, the region marker, and the supervisor settings', () => {
  const plan = planBatch(valid(), 'es-mad', { now: NOW, random: () => 0 });
  assert.equal(plan.image, DIGEST);
  assert.equal(plan.visitsPerHour, 30);
  assert.equal(plan.durationMs, 300000);
  assert.deepEqual(plan.config.allowedHosts, [
    'christianscotti.com',
    'www.christianscotti.com',
    'www.christianscotti.eu'
  ]);
  assert.equal(plan.config.markerHeader, 'X-Synthetic-Traffic: traffic-bot; region=es-mad');
  assert.equal(plan.config.userAgentSuffix, 'TrafficBot/2.2');
  assert.equal(plan.config.maxVisitsPerHour, 30);
  assert.equal(plan.config.iterations, 0);
  assert.equal(plan.config.sessionMode, 'isolated');
  assert.equal(plan.config.startAt, null);
  // 30 an hour for 5 minutes at the fastest gaps needs 5 entries.
  assert.equal(plan.data.urls.length, 5);
  assert.deepEqual(plan.data.urls[0], {
    url: 'https://www.christianscotti.com/',
    steps: [{ action: 'wait', ms: 1000 }]
  });
  // The bot accepts the files exactly as written.
  assert.doesNotThrow(() =>
    resolveSettings({ config: resolveConfig({ file: plan.config }), urls: plan.data.urls })
  );
});

test('the hourly factor follows the region local time', () => {
  const factors = Array(24).fill(1);
  factors[13] = 0; // 13:00 in Madrid is 12:00 UTC in January.
  factors[6] = 2; // 06:00 in Chicago.
  const plan = valid({ hourlyFactors: factors });
  assert.equal(localHour('Europe/Madrid', NOW), 13);
  assert.equal(planBatch(plan, 'es-mad', { now: NOW }), null);
  assert.equal(planBatch(plan, 'us-ord', { now: NOW }).visitsPerHour, 20);
});

test('disabled, expired or unknown regions plan nothing', () => {
  assert.equal(planBatch(valid({ enabled: false }), 'es-mad', { now: NOW }), null);
  assert.equal(planBatch(valid(), 'jp-tyo-3', { now: NOW }), null);
  assert.equal(planBatch(valid(), 'gb-lon', { now: NOW }), null);
  assert.equal(planBatch(valid(), 'es-mad', { now: Date.parse('2027-01-21T00:00:00Z') }), null);
  assert.equal(planBatch(null, 'es-mad', { now: NOW }), null);
});

test('a new batch starts one random gap after the previous batch last visit', () => {
  const lastVisitAt = NOW - 30000;
  const plan = planBatch(valid(), 'es-mad', { now: NOW, random: () => 0, lastVisitAt });
  // Half of the two-minute mean gap at 30 an hour, after the last visit, rounded up to a second.
  assert.equal(plan.config.startAt, new Date(lastVisitAt + 60000).toISOString());
  const late = planBatch(valid(), 'es-mad', {
    now: NOW,
    random: () => 0,
    lastVisitAt: NOW - 600000
  });
  assert.equal(late.config.startAt, null);
});

test('weighted sampling follows the weights', () => {
  const urls = [{ url: 'a', weight: 3 }, { url: 'b' }];
  let seed = 0;
  const random = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  const picks = sample(urls, 4000, random);
  const share = picks.filter(entry => entry.url === 'a').length / picks.length;
  assert.ok(share > 0.7 && share < 0.8, `share was ${share}`);
});
