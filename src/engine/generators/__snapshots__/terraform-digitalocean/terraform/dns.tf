resource "aws_route53_zone" "example_org" {
  name = "example.org"
}

resource "aws_route53_record" "example_org_apex_a" {
  zone_id = aws_route53_zone.example_org.zone_id
  name    = "example.org"
  type    = "A"
  ttl     = 60
  records = [digitalocean_droplet.droplet.ipv4_address]
}

resource "aws_route53_record" "example_org_wildcard_preview_a" {
  zone_id = aws_route53_zone.example_org.zone_id
  name    = "*.preview.example.org"
  type    = "A"
  ttl     = 60
  records = [digitalocean_droplet.droplet.ipv4_address]
}
