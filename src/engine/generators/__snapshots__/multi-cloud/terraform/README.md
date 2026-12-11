# Terraform

Generated from the project model. It creates the cloud side of the design: servers, networks, firewalls, load balancers, databases, DNS. Read the plan before you apply anything: a real apply creates paid resources.

## Providers

- AWS (credentials from the usual AWS_* environment variables or a profile)
- Cloudflare
- Hetzner Cloud

## Files

- `README.md`
- `aws.tf`
- `cloudflare.tf`
- `dns.tf`
- `hetzner.tf`
- `outputs.tf`
- `variables.tf`
- `versions.tf`

## Run it

```sh
terraform init
terraform plan
terraform apply
```

## Variables

No values are stored in the files. Pass them with `-var`, a `terraform.tfvars` file that stays out of git, or `TF_VAR_<name>` environment variables.

- `cloudflare_api_token` (sensitive): Cloudflare API token with Zone:Read, DNS:Edit and Zone Settings:Edit
- `hcloud_token` (sensitive): Hetzner Cloud API token (Project > Security > API tokens)
- `ssh_public_key`: Public SSH key that is allowed to log in to the servers

Sensitive variables are hidden from plan output, but Terraform still writes them into the state file: keep the state private.

## Not covered

- What runs on the servers. Terraform only creates the machines: Docker, the compose projects (`servers/*/docker-compose.yml`), ufw and the proxy configs are done by the other generated files. A fresh Ubuntu image has no Docker.
- Public IP addresses are chosen by the provider. The documentation addresses in the editor are replaced by references to the real resources wherever a DNS record uses them.
- WireGuard networks, home servers and k3s clusters: Terraform cannot create them. They appear as comments in `unmanaged.tf` when the project has any.
- Cloudflare WAF and cache rules, and Cloudflare Tunnels: see `dns/<domain>/cloudflare.md`.
- Kubernetes workloads: see `k8s/`. EKS node groups are not generated.
- Machine sizes are the smallest provider size that covers the model (CPU and memory): check them with the provider before applying.
- Remote state: add a `backend` block to `versions.tf` before you share this with anyone else.
