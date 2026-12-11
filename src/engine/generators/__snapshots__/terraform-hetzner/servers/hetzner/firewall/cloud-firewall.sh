#!/usr/bin/env sh
# Cloud firewall of hetzner (hetzner).
# A reference for the provider CLI, not something to run blindly: check the
# result against what already exists in your account.
set -eu

hcloud firewall create --name hetzner-fw
hcloud firewall add-rule hetzner-fw --direction in --protocol tcp --port 443 --source-ips 0.0.0.0/0 --description 'test'
hcloud firewall add-rule hetzner-fw --direction in --protocol tcp --port 22 --source-ips 203.0.113.9/32 --description 'test'
hcloud firewall add-rule hetzner-fw --direction in --protocol udp --port 8000-8100 --source-ips 10.0.0.0/8 --description 'Range "quoted" ${x}'
hcloud firewall apply-to-resource hetzner-fw --type server --server hetzner
