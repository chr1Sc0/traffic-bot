#!/usr/bin/env node
// Scope: the fleet sends traffic only to hosts whose owner proved control by DNS.
// Policy tooling for CI and for Chris's laptop:
//   node scripts/policy.js keygen PRIVATE_FILE PUBLIC_FILE
//   node scripts/policy.js validate [POLICY_FILE]
//   node scripts/policy.js dns [--if-enabled] [POLICY_FILE]
//   node scripts/policy.js seal [POLICY_FILE] OUT_FILE      (key in POLICY_SIGNING_KEY)
//   node scripts/policy.js upload SEALED_FILE              (bucket settings in FLEET_*)
const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns/promises');
const {
  validatePolicy,
  sealEnvelope,
  generateKeys,
  coveredBy,
  POLICY_KEY
} = require('../supervisor/policy');
const { planBatch } = require('../supervisor/batch');
const { createStorage } = require('../supervisor/storage');
const { resolveConfig, resolveSettings } = require('../config/index');

const DEFAULT_POLICY = path.join(__dirname, '..', 'policy', 'policy.json');

function readPolicy(file = DEFAULT_POLICY) {
  const bytes = fs.readFileSync(file);
  return { bytes, policy: JSON.parse(bytes.toString('utf8')) };
}

/**
 * Validate the policy as it will be signed, then check that the bot accepts every batch
 * the supervisor could build from it: each region at each local hour.
 */
function validate(policy, { now = Date.now() } = {}) {
  const valid = validatePolicy(policy, { now, signing: true });
  const enabled = { ...structuredClone(valid), enabled: true };
  if (!valid.enabled) {
    // Check the batches a disabled policy would produce once enabled, with a dummy image.
    enabled.image ??= `ghcr.io/chr1sc0/traffic-bot@sha256:${'0'.repeat(64)}`;
    enabled.expiresAt = new Date(now + 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  let batches = 0;
  for (const region of Object.keys(valid.regions)) {
    for (let hour = 0; hour < 24; hour++) {
      const plan = planBatch(enabled, region, { now: now + hour * 3600000, random: () => 0.5 });
      if (!plan) continue;
      resolveSettings({ config: resolveConfig({ file: plan.config }), urls: plan.data.urls });
      batches++;
    }
  }
  return { policy: valid, batches };
}

/** Every allowed host must sit under a domain whose TXT records hold its token. */
async function checkDns(policy, { resolveTxt = dns.resolveTxt } = {}) {
  const problems = [];
  for (const [domain, token] of Object.entries(policy.domains)) {
    let records;
    try {
      records = (await resolveTxt(domain)).map(parts => parts.join(''));
    } catch (error) {
      problems.push(`${domain}: TXT lookup failed (${error.code ?? error.message})`);
      continue;
    }
    if (!records.includes(token)) problems.push(`${domain}: no TXT record "${token}"`);
  }
  for (const host of policy.allowedHosts)
    if (!coveredBy(host, Object.keys(policy.domains))) problems.push(`${host}: no verified domain`);
  return problems;
}

async function main([command, ...args]) {
  if (command === 'keygen') {
    const [privateFile, publicFile] = args;
    if (!privateFile || !publicFile) throw new Error('usage: keygen PRIVATE_FILE PUBLIC_FILE');
    const keys = generateKeys();
    fs.writeFileSync(privateFile, keys.privateKey, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(publicFile, keys.publicKey, { flag: 'wx' });
    console.log(`Wrote ${privateFile} (keep secret) and ${publicFile}`);
    return;
  }
  if (command === 'validate') {
    const { batches, policy } = validate(readPolicy(args[0]).policy);
    console.log(
      `Policy serial ${policy.serial} is valid; the bot accepts all ${batches} batch plans`
    );
    return;
  }
  if (command === 'dns') {
    // A disabled policy is the kill switch: publishing it must never wait on DNS.
    const ifEnabled = args[0] === '--if-enabled';
    const policy = validatePolicy(readPolicy(args[ifEnabled ? 1 : 0]).policy);
    if (ifEnabled && !policy.enabled) {
      console.log('Policy is disabled; DNS verification is not required to publish it');
      return;
    }
    const problems = await checkDns(policy);
    if (problems.length) throw new Error(`DNS verification failed:\n${problems.join('\n')}`);
    console.log('Every allowed host is under a verified domain');
    return;
  }
  if (command === 'seal') {
    const [file, out] = args.length === 1 ? [undefined, args[0]] : args;
    if (!out) throw new Error('usage: seal [POLICY_FILE] OUT_FILE');
    const key = process.env.POLICY_SIGNING_KEY;
    if (!key) throw new Error('POLICY_SIGNING_KEY must hold the Ed25519 private key (PEM)');
    const { bytes, policy } = readPolicy(file);
    validate(policy);
    fs.writeFileSync(out, sealEnvelope(bytes, key));
    console.log(`Sealed policy serial ${policy.serial} into ${out}`);
    return;
  }
  if (command === 'upload') {
    if (!args[0]) throw new Error('usage: upload SEALED_FILE');
    const env = name => {
      if (!process.env[name]) throw new Error(`${name} must be set`);
      return process.env[name];
    };
    const storage = createStorage({
      endpoint: env('FLEET_ENDPOINT'),
      bucket: env('FLEET_BUCKET'),
      accessKeyId: env('FLEET_ACCESS_KEY_ID'),
      secretAccessKey: env('FLEET_SECRET_ACCESS_KEY')
    });
    await storage.put(POLICY_KEY, fs.readFileSync(args[0]));
    console.log(`Uploaded ${POLICY_KEY}`);
    return;
  }
  throw new Error('commands: keygen, validate, dns, seal, upload');
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { validate, checkDns, main };
