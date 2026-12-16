#!/usr/bin/env node
// Scope: the fleet sends traffic only to hosts whose owner proved control by DNS.
// The supervisor entry point, started by systemd. Settings come from the environment that
// cloud-init writes; nothing here can create, change or delete infrastructure.
const fs = require('node:fs');
const { Supervisor } = require('./supervisor');
const { createStorage } = require('./storage');
const { createDocker } = require('./docker');

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

async function main() {
  const controller = new AbortController();
  for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => controller.abort());
  const supervisor = new Supervisor({
    region: required('FLEET_REGION'),
    storage: createStorage({
      endpoint: required('FLEET_ENDPOINT'),
      bucket: required('FLEET_BUCKET'),
      accessKeyId: required('FLEET_ACCESS_KEY_ID'),
      secretAccessKey: required('FLEET_SECRET_ACCESS_KEY'),
      ...(process.env.FLEET_SIGNING_REGION ? { region: process.env.FLEET_SIGNING_REGION } : {})
    }),
    docker: createDocker(),
    publicKey: fs.readFileSync(required('FLEET_PUBLIC_KEY_FILE'), 'utf8'),
    stateDir: process.env.FLEET_STATE_DIR || '/var/lib/traffic-bot',
    pollMs: Number(process.env.FLEET_POLL_MS || 60000)
  });
  await supervisor.run(controller.signal);
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
