output "droplet_ipv4" {
  description = "Public IPv4 address of droplet"
  value       = digitalocean_droplet.droplet.ipv4_address
}

output "doks_endpoint" {
  description = "API endpoint of the doks cluster"
  value       = digitalocean_kubernetes_cluster.doks.endpoint
}

output "example_org_name_servers" {
  description = "Name servers to set at the registrar of example.org"
  value       = aws_route53_zone.example_org.name_servers
}
