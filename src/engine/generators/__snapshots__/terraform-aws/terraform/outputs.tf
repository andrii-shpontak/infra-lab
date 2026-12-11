output "bastion_public_ip" {
  description = "Public IPv4 address of bastion"
  value       = aws_instance.bastion.public_ip
}

output "alb_dns_name" {
  description = "DNS name of the alb load balancer"
  value       = aws_lb.alb.dns_name
}

output "rds_endpoint" {
  description = "Endpoint of the rds database"
  value       = aws_db_instance.rds.address
}

output "example_com_name_servers" {
  description = "Name servers to set at the registrar of example.com"
  value       = aws_route53_zone.example_com.name_servers
}
