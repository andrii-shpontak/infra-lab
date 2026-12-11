output "hetzner_ipv4" {
  description = "Public IPv4 address of hetzner"
  value       = hcloud_server.hetzner.ipv4_address
}

output "hetzner_2_ipv4" {
  description = "Public IPv4 address of hetzner-2"
  value       = hcloud_server.hetzner_2.ipv4_address
}
