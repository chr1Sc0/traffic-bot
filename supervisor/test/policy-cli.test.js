// Scope: the CI policy tooling with an injected DNS resolver; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validate, checkDns, main } = require('../../scripts/policy');
const { openEnvelope, verifyPolicy } = require('../policy');
const { KEYS, NOW, policy } = require('./helpers');

test('the repository policy validates and every batch it can produce is accepted', () => {
  const file = path.join(__dirname, '..', '..', 'policy', 'policy.json');
  const { batches } = validate(JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.ok(batches > 0);
});

test('validation fails when the bot would refuse a batch', () => {
  assert.equal(validate(policy(), { now: NOW }).batches, 48);
  assert.throws(
    () => validate(policy({ bot: { waitTime: -1 } }), { now: NOW }),
    /waitTime must be an integer/
  );
  assert.throws(
    () =>
      validate(
        policy({
          urls: [{ url: 'https://www.christianscotti.com/', steps: [{ action: 'jump' }] }]
        }),
        { now: NOW }
      ),
    /action must be/
  );
});

test('DNS verification needs each domain token in its TXT records', async () => {
  const valid = policy();
  const records = {
    'christianscotti.com': [['v=spf1 -all'], ['traffic-bot-verification=abcdefghij', 'klmnop1234']],
    'christianscotti.eu': [['traffic-bot-verification=wrong-token-0000']]
  };
  const resolveTxt = async domain => {
    if (!records[domain]) throw Object.assign(new Error('no data'), { code: 'ENODATA' });
    return records[domain];
  };
  assert.deepEqual(await checkDns(valid, { resolveTxt }), [
    'christianscotti.eu: no TXT record "traffic-bot-verification=qrstuvwxyzABCDEF5678"'
  ]);
  records['christianscotti.eu'] = [['traffic-bot-verification=qrstuvwxyzABCDEF5678']];
  assert.deepEqual(await checkDns(valid, { resolveTxt }), []);
  delete records['christianscotti.eu'];
  assert.match((await checkDns(valid, { resolveTxt }))[0], /TXT lookup failed \(ENODATA\)/);
});

test('seal writes an envelope the supervisor verifies', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-bot-policy-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const expiresAt = new Date(Date.now() + 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const file = path.join(directory, 'policy.json');
  fs.writeFileSync(file, JSON.stringify(policy({ expiresAt })));
  const out = path.join(directory, 'policy.signed.json');
  const previous = process.env.POLICY_SIGNING_KEY;
  process.env.POLICY_SIGNING_KEY = KEYS.privateKey;
  t.after(() => {
    if (previous === undefined) delete process.env.POLICY_SIGNING_KEY;
    else process.env.POLICY_SIGNING_KEY = previous;
  });
  const log = console.log;
  console.log = () => {};
  try {
    await main(['seal', file, out]);
    await main(['keygen', path.join(directory, 'private.pem'), path.join(directory, 'public.pem')]);
  } finally {
    console.log = log;
  }
  const { bytes, signature } = openEnvelope(fs.readFileSync(out));
  assert.deepEqual(bytes, fs.readFileSync(file));
  assert.equal(verifyPolicy(bytes, signature, KEYS.publicKey).serial, 5);
  assert.match(fs.readFileSync(path.join(directory, 'public.pem'), 'utf8'), /BEGIN PUBLIC KEY/);
  if (process.platform !== 'win32')
    assert.equal(fs.statSync(path.join(directory, 'private.pem')).mode & 0o777, 0o600);
});
