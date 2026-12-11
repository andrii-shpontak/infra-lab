variable "cloudflare_api_token" {
  description = "Cloudflare API token with Zone:Read, DNS:Edit and Zone Settings:Edit"
  type        = string
  sensitive   = true
}

variable "hcloud_token" {
  description = "Hetzner Cloud API token (Project > Security > API tokens)"
  type        = string
  sensitive   = true
}

variable "ssh_public_key" {
  description = "Public SSH key that is allowed to log in to the servers"
  type        = string
}
