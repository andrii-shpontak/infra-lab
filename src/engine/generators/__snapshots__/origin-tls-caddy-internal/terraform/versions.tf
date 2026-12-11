terraform {
  required_version = ">= 1.5"

  required_providers {
    cloudflare = { source = "cloudflare/cloudflare", version = "~> 4.40" }
    hcloud     = { source = "hetznercloud/hcloud", version = "~> 1.49" }
  }
}
