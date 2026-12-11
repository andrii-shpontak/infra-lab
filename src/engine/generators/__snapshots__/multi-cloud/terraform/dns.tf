resource "cloudflare_record" "example_com_apex_a" {
  zone_id = data.cloudflare_zone.example_com.id
  name    = "@"
  type    = "A"
  content = aws_instance.app_1.public_ip
  ttl     = 1
  proxied = true
}

resource "cloudflare_record" "example_com_api_a" {
  zone_id = data.cloudflare_zone.example_com.id
  name    = "api"
  type    = "A"
  content = aws_instance.app_1.public_ip
  ttl     = 1
  proxied = true
}
