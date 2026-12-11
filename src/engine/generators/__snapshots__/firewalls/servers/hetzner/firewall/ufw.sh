#!/usr/bin/env sh
# ufw rules of hetzner. Run on the server as root.
set -eu

ufw --force reset
ufw default deny incoming
ufw default allow outgoing

ufw allow from 203.0.113.9/32 to any port 22 proto tcp comment 'test'

ufw --force enable
