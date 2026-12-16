// Scope: shared fixtures for the supervisor tests; fake storage and Docker only.
const { generateKeys, sealEnvelope } = require('../policy');

const KEYS = generateKeys();
const DIGEST = `ghcr.io/chr1sc0/traffic-bot@sha256:${'a'.repeat(64)}`;
const NOW = Date.parse('2027-01-15T12:00:00Z');

/** A valid enabled policy; `overrides` replace top-level fields. */
function policy(overrides = {}) {
  return {
    policyVersion: 1,
    serial: 5,
    enabled: true,
    expiresAt: '2027-01-20T00:00:00Z',
    image: DIGEST,
    domains: {
      'christianscotti.com': 'traffic-bot-verification=abcdefghijklmnop1234',
      'christianscotti.eu': 'traffic-bot-verification=qrstuvwxyzABCDEF5678'
    },
    allowedHosts: ['christianscotti.com', 'www.christianscotti.com', 'www.christianscotti.eu'],
    marker: { header: 'X-Synthetic-Traffic: traffic-bot', userAgentSuffix: 'TrafficBot/2.2' },
    visitsPerHour: 30,
    hourlyFactors: Array(24).fill(1),
    batchMinutes: 5,
    bot: { sessionMode: 'isolated', waitTime: 3000 },
    defaultSteps: [{ action: 'wait', ms: 1000 }],
    urls: [
      { url: 'https://www.christianscotti.com/', weight: 3 },
      { url: 'https://www.christianscotti.eu/', steps: [{ action: 'scroll' }] }
    ],
    regions: {
      'es-mad': { timezone: 'Europe/Madrid' },
      'us-ord': { timezone: 'America/Chicago', visitsPerHour: 10 },
      'jp-tyo-3': { timezone: 'Asia/Tokyo', enabled: false }
    },
    ...overrides
  };
}

function seal(value, privateKey = KEYS.privateKey) {
  return Buffer.from(sealEnvelope(JSON.stringify(value), privateKey));
}

/** An in-memory bucket. Set `failing` to make every call reject like a network error. */
function memoryStorage(objects = {}) {
  const store = new Map(Object.entries(objects));
  return {
    store,
    failing: false,
    async get(key) {
      if (this.failing) throw new Error('network down');
      return store.get(key) ?? null;
    },
    async put(key, body) {
      if (this.failing) throw new Error('network down');
      store.set(key, Buffer.from(body));
    }
  };
}

module.exports = { KEYS, DIGEST, NOW, policy, seal, memoryStorage };
