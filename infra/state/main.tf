# Bootstrap: the private, versioned bucket that holds the fleet's Terraform state.
# Run once from your laptop. Its own small state stays local in this folder; keep
# terraform.tfstate from here in your password manager, not in Git.
terraform {
  required_version = ">= 1.10"
  required_providers {
    linode = {
      source  = "linode/linode"
      version = "~> 3.0"
    }
  }
}

provider "linode" {
  # Reads LINODE_TOKEN from the environment.
}

variable "region" {
  description = "Object Storage region for the state bucket."
  type        = string
  default     = "es-mad"
}

variable "bucket" {
  description = "Globally unique name of the state bucket."
  type        = string
}

resource "linode_object_storage_bucket" "state" {
  region     = var.region
  label      = var.bucket
  acl        = "private"
  versioning = true
}

# A key that can reach only this bucket, for the Terraform S3 backend.
resource "linode_object_storage_key" "state" {
  label = "traffic-bot-terraform-state"
  bucket_access {
    bucket_name = linode_object_storage_bucket.state.label
    region      = var.region
    permissions = "read_write"
  }
}

output "backend_endpoint" {
  value = "https://${linode_object_storage_bucket.state.s3_endpoint}"
}

output "access_key" {
  value = linode_object_storage_key.state.access_key
}

output "secret_key" {
  value     = linode_object_storage_key.state.secret_key
  sensitive = true
}
