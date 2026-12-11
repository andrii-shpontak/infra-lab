#!/usr/bin/env sh
# Cloud firewall of ec2 (aws).
# A reference for the provider CLI, not something to run blindly: check the
# result against what already exists in your account.
set -eu

# Set SECURITY_GROUP_ID to the security group attached to the instance.
aws ec2 authorize-security-group-ingress --group-id "$SECURITY_GROUP_ID" --protocol tcp --port 22 --cidr 0.0.0.0/0
aws ec2 authorize-security-group-ingress --group-id "$SECURITY_GROUP_ID" --protocol tcp --port 443 --cidr 0.0.0.0/0
aws ec2 authorize-security-group-ingress --group-id "$SECURITY_GROUP_ID" --protocol udp --port 8000-8100 --cidr 10.0.0.0/8
