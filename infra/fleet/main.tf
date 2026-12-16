locals {
  tags = ["traffic-bot"]
  supervisor_files = {
    for name in ["index.js", "supervisor.js", "policy.js", "batch.js", "storage.js", "docker.js"] :
    name => file("${path.module}/../../supervisor/${name}")
  }
  user_data = {
    for region in var.regions : region => base64encode(templatefile("${path.module}/cloud-init.yaml.tftpl", {
      region            = region
      endpoint          = "https://${linode_object_storage_bucket.fleet.s3_endpoint}"
      bucket            = linode_object_storage_bucket.fleet.label
      access_key        = linode_object_storage_key.machines.access_key
      secret_key        = linode_object_storage_key.machines.secret_key
      policy_public_key = var.policy_public_key
      registry_username = var.registry_username
      registry_token    = var.registry_token
      supervisor_files  = local.supervisor_files
    }))
  }
}

# The fleet bucket: policy/ (written by CI), heartbeats/ and reports/ (written by machines).
resource "linode_object_storage_bucket" "fleet" {
  region = var.bucket_region
  label  = var.bucket
  acl    = "private"

  lifecycle_rule {
    id      = "expire-reports"
    prefix  = "reports/"
    enabled = true
    expiration {
      days = var.report_retention_days
    }
  }
}

# The machines' key. Linode keys cannot be limited to a prefix, but a leaked key still
# cannot sign a policy or replay an older one.
resource "linode_object_storage_key" "machines" {
  label = "traffic-bot-machines"
  bucket_access {
    bucket_name = linode_object_storage_bucket.fleet.label
    region      = var.bucket_region
    permissions = "read_write"
  }
}

# The key the Fleet policy workflow uses to upload the signed policy.
resource "linode_object_storage_key" "ci" {
  label = "traffic-bot-policy-ci"
  bucket_access {
    bucket_name = linode_object_storage_bucket.fleet.label
    region      = var.bucket_region
    permissions = "read_write"
  }
}

resource "linode_instance" "bot" {
  for_each        = var.regions
  label           = "traffic-bot-${each.key}"
  region          = each.key
  type            = var.instance_type
  image           = var.image
  tags            = local.tags
  authorized_keys = var.ssh_authorized_keys

  metadata {
    user_data = local.user_data[each.key]
  }

  lifecycle {
    # The Linode API refuses user data above 65535 bytes once base64 encoded.
    precondition {
      condition     = length(local.user_data[each.key]) <= 65535
      error_message = "cloud-init user data exceeds the 65535 byte Linode limit."
    }
    # A new supervisor or new secrets need a new machine; cloud-init runs only once.
    replace_triggered_by = [linode_object_storage_key.machines]
  }
}

# No inbound traffic except optional break-glass SSH. Outbound is the emergency switch.
resource "linode_firewall" "fleet" {
  label           = "traffic-bot-fleet"
  tags            = local.tags
  inbound_policy  = "DROP"
  outbound_policy = var.egress_open ? "ACCEPT" : "DROP"
  linodes         = [for instance in linode_instance.bot : instance.id]

  dynamic "inbound" {
    for_each = length(var.ssh_authorized_keys) > 0 && length(var.ssh_allowed_ipv4) > 0 ? [1] : []
    content {
      label    = "break-glass-ssh"
      action   = "ACCEPT"
      protocol = "TCP"
      ports    = "22"
      ipv4     = var.ssh_allowed_ipv4
    }
  }
}
