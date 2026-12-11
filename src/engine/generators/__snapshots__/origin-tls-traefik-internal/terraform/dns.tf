resource "cloudflare_record" "example_com_app_a" {
  zone_id = data.cloudflare_zone.example_com.id
  name    = "app"
  type    = "A"
  content = hcloud_server.hetzner.ipv4_address
  ttl     = 1
  proxied = true
}
