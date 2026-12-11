#!/usr/bin/env sh
# Cloud firewall of app-1 (aws).
# A reference for the provider CLI, not something to run blindly: check the
# result against what already exists in your account.
set -eu

# Set SECURITY_GROUP_ID to the security group attached to the instance.
# Set ALB_SECURITY_GROUP_ID to the security group of alb.
aws ec2 authorize-security-group-ingress --group-id "$SECURITY_GROUP_ID" --protocol tcp --port 3000 --source-group "$ALB_SECURITY_GROUP_ID"
