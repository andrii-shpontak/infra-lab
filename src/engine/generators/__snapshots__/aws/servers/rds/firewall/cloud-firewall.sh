#!/usr/bin/env sh
# Cloud firewall of rds (aws).
# A reference for the provider CLI, not something to run blindly: check the
# result against what already exists in your account.
set -eu

# Set SECURITY_GROUP_ID to the security group attached to the instance.
aws ec2 authorize-security-group-ingress --group-id "$SECURITY_GROUP_ID" --protocol tcp --port 5432 --cidr 10.0.0.0/16
