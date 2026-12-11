#!/usr/bin/env sh
# ufw rules of hetzner. Run on the server as root.
set -eu

ufw --force reset
ufw default deny incoming
ufw default allow outgoing

ufw allow from 203.0.113.9/32 to any port 22 proto tcp comment 'Alice'\''s SSH'
ufw allow 80/tcp comment 'HTTP'
ufw allow from 10.0.0.0/8 to any port 8000:8100 proto udp comment 'Range'

ufw --force enable

# Docker publishes these ports through its own iptables rules, which are checked
# before ufw, so the rules above do not filter them:
#   80/tcp (edge)
#   443/tcp (edge)
# https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw
