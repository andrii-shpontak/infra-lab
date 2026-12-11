output "hetzner_ipv4" {
  description = "Public IPv4 address of hetzner"
  value       = hcloud_server.hetzner.ipv4_address
}
