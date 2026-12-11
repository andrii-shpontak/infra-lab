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
    port        = "443"
    source_ips  = ["0.0.0.0/0"]
    description = "test"
  }

  rule {
    direction   = "in"
    protocol    = "udp"
    port        = "8000-8100"
    source_ips  = ["10.0.0.0/8"]
    description = "Alice's range"
  }
}

resource "hcloud_firewall_attachment" "hetzner" {
  firewall_id = hcloud_firewall.hetzner.id
  server_ids  = [hcloud_server.hetzner.id]
}
