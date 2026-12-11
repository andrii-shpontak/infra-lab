#!/usr/bin/env sh
# Cloud firewall of droplet (digitalocean).
# A reference for the provider CLI, not something to run blindly: check the
# result against what already exists in your account.
set -eu

# Set DROPLET_ID to the droplet that should get this firewall.
doctl compute firewall create --name droplet-fw --inbound-rules "protocol:tcp,ports:443,address:0.0.0.0/0 protocol:udp,ports:8000-8100,address:10.0.0.0/8" --droplet-ids "$DROPLET_ID"
