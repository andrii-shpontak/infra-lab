output "hetzner_ipv4" {
  description = "Public IPv4 address of hetzner"
  value       = hcloud_server.hetzner.ipv4_address
}

output "droplet_ipv4" {
  description = "Public IPv4 address of droplet"
  value       = digitalocean_droplet.droplet.ipv4_address
}

output "ec2_public_ip" {
  description = "Public IPv4 address of ec2"
  value       = aws_instance.ec2.public_ip
}
