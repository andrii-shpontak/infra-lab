#!/usr/bin/env sh
# Cloud firewall of hetzner (hetzner).
# A reference for the provider CLI, not something to run blindly: check the
# result against what already exists in your account.
set -eu

hcloud firewall create --name hetzner-fw
hcloud firewall add-rule hetzner-fw --direction in --protocol tcp --port 22 --source-ips 203.0.113.9/32 --description 'test'
hcloud firewall apply-to-resource hetzner-fw --type server --server hetzner
