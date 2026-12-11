provider "hetznerdns" {
  apitoken = var.hetznerdns_token
}

resource "hetznerdns_zone" "example_com" {
  name = "example.com"
  ttl  = 3600
}

resource "hetznerdns_record" "example_com_apex_a" {
  zone_id = hetznerdns_zone.example_com.id
  name    = "@"
  type    = "A"
  value   = hcloud_server.hetzner.ipv4_address
  ttl     = 300
}

resource "hetznerdns_record" "example_com_www_cname" {
  zone_id = hetznerdns_zone.example_com.id
  name    = "www"
  type    = "CNAME"
  value   = "example.net."
  ttl     = 300
}

resource "hetznerdns_record" "example_com_apex_txt" {
  zone_id = hetznerdns_zone.example_com.id
  name    = "@"
  type    = "TXT"
  value   = "v=spf1 -all"
  ttl     = 300
}
