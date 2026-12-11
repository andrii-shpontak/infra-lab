provider "digitalocean" {
  token = var.do_token
}

resource "digitalocean_ssh_key" "default" {
  name       = "infra-lab"
  public_key = var.ssh_public_key
}

resource "digitalocean_vpc" "vpc" {
  name     = "vpc"
  region   = "fra1"
  ip_range = "10.0.0.0/16"
}

resource "digitalocean_droplet" "droplet" {
  name     = "droplet"
  size     = "s-2vcpu-4gb"
  image    = "ubuntu-24-04-x64"
  region   = "fra1"
  ssh_keys = [digitalocean_ssh_key.default.fingerprint]
  vpc_uuid = digitalocean_vpc.vpc.id
}

resource "digitalocean_firewall" "droplet" {
  name        = "droplet-fw"
  droplet_ids = [digitalocean_droplet.droplet.id]

  inbound_rule {
    protocol         = "tcp"
    port_range       = "443"
    source_addresses = ["0.0.0.0/0"]
  }

  outbound_rule {
    protocol              = "tcp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "udp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "icmp"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }
}

data "digitalocean_kubernetes_versions" "doks" {
  version_prefix = "1.32."
}

resource "digitalocean_kubernetes_cluster" "doks" {
  name    = "doks"
  region  = "fra1"
  version = data.digitalocean_kubernetes_versions.doks.latest_version

  node_pool {
    name       = "default"
    size       = "s-2vcpu-4gb"
    node_count = 2
  }
}

resource "digitalocean_kubernetes_node_pool" "doks_batch" {
  cluster_id = digitalocean_kubernetes_cluster.doks.id
  name       = "batch"
  size       = "s-4vcpu-8gb"
  node_count = 1
}
