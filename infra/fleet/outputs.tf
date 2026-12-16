output "addresses" {
  description = "Fleet addresses per region, for the Google Analytics internal traffic rule."
  value = {
    for region, instance in linode_instance.bot : region => {
      ipv4 = tolist(instance.ipv4)
      ipv6 = split("/", instance.ipv6)[0]
    }
  }
}

output "fleet_endpoint" {
  description = "FLEET_ENDPOINT for the Fleet policy workflow."
  value       = "https://${linode_object_storage_bucket.fleet.s3_endpoint}"
}

output "ci_access_key_id" {
  description = "FLEET_ACCESS_KEY_ID secret for the Fleet policy workflow."
  value       = linode_object_storage_key.ci.access_key
}

output "ci_secret_access_key" {
  description = "FLEET_SECRET_ACCESS_KEY secret for the Fleet policy workflow."
  value       = linode_object_storage_key.ci.secret_key
  sensitive   = true
}
