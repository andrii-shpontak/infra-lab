provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

data "cloudflare_zone" "example_com" {
  name = "example.com"
}

resource "cloudflare_zone_settings_override" "example_com" {
  zone_id = data.cloudflare_zone.example_com.id

  settings {
    ssl              = "strict"
    always_use_https = "on"
  }
}

# 1 WAF rule(s) and 1 cache rule(s) are not generated:
# the provider resources for them (rulesets) differ between provider majors.
# WAF: https://developers.cloudflare.com/waf/custom-rules/
# Cache: https://developers.cloudflare.com/cache/how-to/cache-rules/
