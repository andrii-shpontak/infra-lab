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
