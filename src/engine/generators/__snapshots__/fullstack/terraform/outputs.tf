output "app_1_ipv4" {
  description = "Public IPv4 address of app-1"
  value       = hcloud_server.app_1.ipv4_address
}
