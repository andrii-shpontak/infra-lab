provider "hcloud" {
  token = var.hcloud_token
}

resource "hcloud_ssh_key" "default" {
  name       = "infra-lab"
  public_key = var.ssh_public_key
}

resource "hcloud_server" "hetzner" {
  name        = "hetzner"
  server_type = "cx22"
  image       = "ubuntu-24.04"
  location    = "fsn1"
  ssh_keys    = [hcloud_ssh_key.default.id]
}

resource "hcloud_firewall" "hetzner" {
  name = "hetzner-fw"

  rule {
    direction   = "in"
    protocol    = "tcp"
    port        = "22"
    source_ips  = ["203.0.113.9/32"]
    description = "test"
  }
}

resource "hcloud_firewall_attachment" "hetzner" {
  firewall_id = hcloud_firewall.hetzner.id
  server_ids  = [hcloud_server.hetzner.id]
}
