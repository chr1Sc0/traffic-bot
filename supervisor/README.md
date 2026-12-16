# Fleet supervisor

The supervisor runs on each fleet machine as a systemd service. It uses only Node.js
built-ins, so it needs Node 20 or later and Docker on the host, and nothing else from this
repository. Terraform installs it with cloud-init.

Every 60 seconds it reads `policy/policy.signed.json` from the fleet bucket and verifies
the Ed25519 signature with the public key on the machine. A missing, forged, invalid,
expired or rolled-back policy counts as `enabled: false`. A network failure keeps the last
verified policy, which still stops at its own expiry.

When the policy allows its region, the supervisor runs a batch: one bot container for
`batchMinutes`, with the URL list sampled by weight and the rate scaled by the local hour.
The container runs read-only with the same limits as `compose.yaml`. While it runs, the
supervisor keeps polling. If the region is switched off or the image changes, it sends
SIGTERM, and the bot finishes its visit and writes its report within 45 seconds. Each
batch starts one random gap after the previous batch's last visit, so batches join
without a burst.

After each batch it uploads the bot's report to `reports/<region>/<date>/<runId>.json`.
Every poll it writes `heartbeats/<region>.json`:

```json
{
  "region": "de-fra-2",
  "at": "2027-01-15T12:00:00.000Z",
  "state": "running",
  "policySerial": 7,
  "image": "ghcr.io/chr1sc0/traffic-bot@sha256:...",
  "visitsLastHour": 29,
  "failuresLastHour": 1,
  "freeMemoryBytes": 812000000,
  "lastError": null,
  "supervisorVersion": 1
}
```

`state` is `running` during a batch, `paused` when the policy allows the region but the
hourly factor is zero, and `stopped` otherwise.

## Environment

| Variable | Meaning |
| --- | --- |
| `FLEET_REGION` | This machine's Linode region id, as named in the policy. |
| `FLEET_ENDPOINT` | Object Storage endpoint, such as `https://es-mad-1.linodeobjects.com`. |
| `FLEET_BUCKET` | The fleet bucket. |
| `FLEET_ACCESS_KEY_ID`, `FLEET_SECRET_ACCESS_KEY` | A key limited to the fleet bucket. Linode keys cannot be limited to a prefix, but a leaked key still cannot forge a signed policy or replay an older one. |
| `FLEET_SIGNING_REGION` | Optional Signature Version 4 region; defaults to the endpoint's first label. |
| `FLEET_PUBLIC_KEY_FILE` | The policy public key (PEM). |
| `FLEET_STATE_DIR` | Batch files, reports and saved state. Default `/var/lib/traffic-bot`. |
