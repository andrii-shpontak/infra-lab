resource "cloudflare_record" "example_com_app_cname" {
  zone_id = data.cloudflare_zone.example_com.id
  name    = "app"
  type    = "CNAME"
  content = "cloudflared.cfargotunnel.com"
  ttl     = 1
  proxied = true
}

resource "cloudflare_record" "example_com_api_cname" {
  zone_id = data.cloudflare_zone.example_com.id
  name    = "api"
  type    = "CNAME"
  content = "cloudflared.cfargotunnel.com"
  ttl     = 1
  proxied = true
}
