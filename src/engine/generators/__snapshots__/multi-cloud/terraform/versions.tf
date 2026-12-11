terraform {
  required_version = ">= 1.5"

  required_providers {
    aws        = { source = "hashicorp/aws", version = "~> 5.80" }
    cloudflare = { source = "cloudflare/cloudflare", version = "~> 4.40" }
    hcloud     = { source = "hetznercloud/hcloud", version = "~> 1.49" }
  }
}
