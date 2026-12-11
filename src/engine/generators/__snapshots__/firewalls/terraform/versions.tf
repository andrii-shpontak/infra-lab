terraform {
  required_version = ">= 1.5"

  required_providers {
    aws          = { source = "hashicorp/aws", version = "~> 5.80" }
    digitalocean = { source = "digitalocean/digitalocean", version = "~> 2.43" }
    hcloud       = { source = "hetznercloud/hcloud", version = "~> 1.49" }
  }
}
