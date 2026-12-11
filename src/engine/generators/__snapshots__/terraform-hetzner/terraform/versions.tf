terraform {
  required_version = ">= 1.5"

  required_providers {
    hcloud     = { source = "hetznercloud/hcloud", version = "~> 1.49" }
    hetznerdns = { source = "timohirt/hetznerdns", version = "~> 2.2" }
  }
}
