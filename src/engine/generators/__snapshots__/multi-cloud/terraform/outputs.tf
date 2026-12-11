output "db_1_ipv4" {
  description = "Public IPv4 address of db-1"
  value       = hcloud_server.db_1.ipv4_address
}

output "app_1_public_ip" {
  description = "Public IPv4 address of app-1"
  value       = aws_instance.app_1.public_ip
}
