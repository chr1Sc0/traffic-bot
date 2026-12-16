# Fleet policy

`policy.json` steers every machine of the Linode fleet. It is the only way to change the
fleet's traffic: there is no control server. Edit it in a pull request, merge, and the
**Fleet policy** workflow validates it, signs it and uploads it to the fleet bucket. Each
machine reads it every 60 seconds.

## Changing the policy

Increase `serial` with every change. A machine refuses a policy whose serial is lower than
one it has already accepted, so an old signed policy cannot be replayed.

| Field | Meaning |
| --- | --- |
| `enabled` | `false` stops every region within about two minutes. This is the normal kill switch. |
| `expiresAt` | UTC time after which machines stop by themselves. When enabled, at most 15 days ahead at signing time. |
| `image` | The bot image, pinned by digest: `ghcr.io/chr1sc0/traffic-bot@sha256:...`. Changing it restarts running batches. |
| `domains` | Each domain and the TXT record that proves Chris controls it. |
| `allowedHosts` | Exact hosts the bot may navigate to. Each must be under a verified domain. |
| `marker` | The `X-Synthetic-Traffic` header and User-Agent suffix on every page navigation. The supervisor adds `region=` and the bot adds `run=`. |
| `visitsPerHour` | Target per region, at most 120. |
| `hourlyFactors` | 24 multipliers from 0 to 2, by each region's local hour. |
| `batchMinutes` | Length of one bounded bot run. |
| `bot` | Other bot settings, such as `waitTime`. The supervisor owns hosts, markers, rate, duration and browser safety settings. |
| `defaultSteps` | Journey steps for every URL without its own `steps`; here the cookie consent click. |
| `urls` | Target pages, each with an optional `weight`, `steps` and `expect`. |
| `regions` | Linode region ids with their time zone, and an optional `enabled` or `visitsPerHour` override. |

## Checks

`node scripts/policy.js validate` checks the schema and limits, then builds every batch
each region could run during the day and checks that the bot accepts it. The global budget
is 600 visits an hour across all regions at the peak hourly factor.

`node scripts/policy.js dns` checks that each domain publishes its token as a TXT record:

```text
christianscotti.com.  TXT  "traffic-bot-verification=jv1BovTrISEB8oa95FpYhcT3"
christianscotti.eu.   TXT  "traffic-bot-verification=ogW82smOHHW8VeFWXlji3MIn"
```

The workflow requires this check before it publishes an enabled policy. A disabled policy
is always published, so the kill switch never waits on DNS.

## One-time setup

1. Create the signing key pair on your laptop:
   `node scripts/policy.js keygen policy-signing.pem policy-public.pem`.
2. Store `policy-signing.pem` as the `POLICY_SIGNING_KEY` secret of the `fleet` GitHub
   environment, then delete the local copy. `policy-public.pem` goes to every machine
   through Terraform.
3. In the `fleet` environment, add the variables `FLEET_ENDPOINT` (for example
   `https://es-mad-1.linodeobjects.com`) and `FLEET_BUCKET`, and the secrets
   `FLEET_ACCESS_KEY_ID` and `FLEET_SECRET_ACCESS_KEY` for a key that can write `policy/`.

Until the secrets exist, the workflow validates the policy and skips publishing.
