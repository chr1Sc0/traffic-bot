# Fleet infrastructure

Terraform for the Linode fleet. It runs only from your laptop. CI formats and validates
this code but never plans or applies it, and no Linode token ever reaches CI or a machine.

- `state/` creates the private, versioned bucket that holds the fleet's Terraform state.
  Run it once; its own small state stays local.
- `fleet/` creates the fleet bucket (policy, heartbeats, reports), two bucket keys, one
  Linode 2 GB machine per region with cloud-init, and the Cloud Firewall.

Each machine runs Debian 13 with Docker and the supervisor from `supervisor/`. It has no
login unless you set `ssh_authorized_keys`, and the firewall drops all inbound traffic
except optional SSH from `ssh_allowed_ipv4`.

## Phase 1: pilot in one region

1. Create a Linode personal access token with read/write on Linodes, Firewalls and Object
   Storage, and an expiry date. `export LINODE_TOKEN=...`
2. State bucket: `cd infra/state && terraform init && terraform apply -var bucket=<name>`.
   Keep the output keys in your password manager.
3. Copy `fleet/backend.hcl.example` to `fleet/backend.hcl`, export `AWS_ACCESS_KEY_ID` and
   `AWS_SECRET_ACCESS_KEY` with the state key, then `terraform init -backend-config=backend.hcl`.
4. Copy `fleet/terraform.tfvars.example` to `fleet/terraform.tfvars` with one region, the
   policy public key and a GitHub token that has only `read:packages`.
5. `terraform plan`, read it, then `terraform apply`.
6. Put `fleet_endpoint`, the bucket name, `ci_access_key_id` and
   `terraform output -raw ci_secret_access_key` into the `fleet` GitHub environment
   (see `policy/README.md`).
7. Add the `addresses` output to the Google Analytics internal traffic rule.
8. Tag a release such as `v2.2.0`, copy the image digest from the **Release image** run,
   set it in `policy/policy.json` with `enabled: true`, enable only the pilot region, and
   merge.

## Kill switches, gentlest first

1. Set `enabled: false` in the policy and merge. Batches stop within about two minutes.
2. `terraform apply -var egress_open=false` drops all outbound traffic at the firewall.
3. Do nothing: an enabled policy expires within 15 days and the fleet stops by itself.
4. `terraform destroy`.

The Phase 1 gate includes a drill of the first two: flip `enabled`, time the silence in
the heartbeats, then close egress and confirm that no packets leave.

## Teardown

Set `enabled: false` and wait two minutes. Run `terraform destroy` in `fleet/` and read
the plan first. Check `linode-cli linodes list --tags traffic-bot` for leftovers, revoke
the registry token and the Linode token, remove the DNS TXT records, and remove the old
addresses from the Google Analytics rule.
