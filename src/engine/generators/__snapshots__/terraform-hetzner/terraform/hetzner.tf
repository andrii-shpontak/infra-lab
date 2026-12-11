provider "hcloud" {
  token = var.hcloud_token
}

resource "hcloud_ssh_key" "default" {
  name       = "infra-lab"
  public_key = var.ssh_public_key
}

resource "hcloud_network" "vpc" {
  name     = "vpc"
  ip_range = "10.0.0.0/16"
}

resource "hcloud_network_subnet" "vpc" {
  network_id   = hcloud_network.vpc.id
  type         = "cloud"
  network_zone = "eu-central"
  ip_range     = "10.0.0.0/16"
}

resource "hcloud_server" "hetzner" {
  name        = "hetzner"
  server_type = "cx22"
  image       = "ubuntu-24.04"
  location    = "fsn1"
  ssh_keys    = [hcloud_ssh_key.default.id]
}

resource "hcloud_server_network" "hetzner_vpc" {
  server_id  = hcloud_server.hetzner.id
  network_id = hcloud_network.vpc.id
  ip         = "10.0.0.2"
  depends_on = [hcloud_network_subnet.vpc]
}

resource "hcloud_firewall" "hetzner" {
  name = "hetzner-fw"

  rule {
    direction   = "in"
    protocol    = "tcp"
    port        = "443"
    source_ips  = ["0.0.0.0/0"]
    description = "test"
  }

  rule {
    direction   = "in"
    protocol    = "tcp"
    port        = "22"
    source_ips  = ["203.0.113.9/32"]
    description = "test"
  }

  rule {
    direction   = "in"
    protocol    = "udp"
    port        = "8000-8100"
    source_ips  = ["10.0.0.0/8"]
    description = "Range \"quoted\" $${x}"
  }
}

resource "hcloud_firewall_attachment" "hetzner" {
  firewall_id = hcloud_firewall.hetzner.id
  server_ids  = [hcloud_server.hetzner.id]
}

resource "hcloud_server" "hetzner_2" {
  name        = "hetzner-2"
  server_type = "cx52"
  image       = "ubuntu-24.04"
  location    = "ash"
  ssh_keys    = [hcloud_ssh_key.default.id]
}

resource "hcloud_server_network" "hetzner_2_vpc" {
  server_id  = hcloud_server.hetzner_2.id
  network_id = hcloud_network.vpc.id
  ip         = "10.0.0.3"
  depends_on = [hcloud_network_subnet.vpc]
}
