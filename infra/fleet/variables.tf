variable "regions" {
  description = "One fleet machine per Linode region. Keys must match the policy's regions."
  type        = set(string)
  default     = ["us-ord", "br-gru", "gb-lon", "de-fra-2", "sg-sin-2", "jp-tyo-3"]
}

variable "instance_type" {
  description = "Linode plan. g6-standard-1 is the 2 GB shared CPU plan."
  type        = string
  default     = "g6-standard-1"
}

variable "image" {
  description = "Host operating system image with cloud-init and Metadata support."
  type        = string
  default     = "linode/debian13"
}

variable "egress_open" {
  description = "Emergency kill switch. false drops all outbound traffic from every machine."
  type        = bool
  default     = true
}

variable "bucket_region" {
  description = "Object Storage region of the fleet bucket."
  type        = string
  default     = "es-mad"
}

variable "bucket" {
  description = "Globally unique name of the fleet bucket (policy, heartbeats, reports)."
  type        = string
}

variable "policy_public_key" {
  description = "PEM public key that verifies the signed policy (from scripts/policy.js keygen)."
  type        = string
}

variable "registry_username" {
  description = "GitHub user that owns the read-only registry token."
  type        = string
}

variable "registry_token" {
  description = "GitHub token with only the read:packages scope, for docker pull from ghcr.io."
  type        = string
  sensitive   = true
}

variable "ssh_authorized_keys" {
  description = "Optional SSH public keys for break-glass access. Empty means no login at all."
  type        = list(string)
  default     = []
}

variable "ssh_allowed_ipv4" {
  description = "IPv4 CIDRs allowed to reach SSH when keys are set, such as your home address /32."
  type        = list(string)
  default     = []
}

variable "report_retention_days" {
  description = "Days before uploaded reports are deleted from the bucket."
  type        = number
  default     = 90
}
