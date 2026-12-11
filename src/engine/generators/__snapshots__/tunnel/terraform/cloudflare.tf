provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

data "cloudflare_zone" "example_com" {
  name = "example.com"
}

resource "cloudflare_zone_settings_override" "example_com" {
  zone_id = data.cloudflare_zone.example_com.id

  settings {
    ssl              = "full"
    always_use_https = "off"
  }
}
