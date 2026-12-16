terraform {
  required_version = ">= 1.10"
  required_providers {
    linode = {
      source  = "linode/linode"
      version = "~> 3.0"
    }
  }
  # Linode Object Storage through the S3 backend. Bucket, endpoint and keys come from
  # backend.hcl (see backend.hcl.example) and the AWS_* environment variables.
  backend "s3" {
    key                         = "fleet/terraform.tfstate"
    region                      = "us-east-1"
    use_path_style              = true
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_metadata_api_check     = true
    skip_s3_checksum            = true
  }
}

provider "linode" {
  # Reads LINODE_TOKEN from the environment. Never stored on a machine.
}
