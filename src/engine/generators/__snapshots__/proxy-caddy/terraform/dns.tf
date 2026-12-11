resource "cloudflare_record" "example_com_apex_a" {
  zone_id = data.cloudflare_zone.example_com.id
  name    = "@"
  type    = "A"
  content = hcloud_server.hetzner.ipv4_address
  ttl     = 1
  proxied = true
}

resource "cloudflare_record" "example_com_www_cname" {
  zone_id = data.cloudflare_zone.example_com.id
  name    = "www"
  type    = "CNAME"
  content = "example.net"
  ttl     = 300
  proxied = false
}
