#!/usr/bin/env bash
# Runs the real tools (Docker images) over every generated snapshot, so a config that
# Infra Lab writes but the tool rejects fails here instead of on a user's server.
set -u

root=$(cd "$(dirname "$0")/.." && pwd)
snapshots="$root/src/engine/generators/__snapshots__"
caddy_image=caddy:2-alpine
nginx_image=nginx:1.27-alpine
terraform_image=hashicorp/terraform:1.9
kubectl_image=registry.k8s.io/kubectl:v1.32.0
kubeconform_image=ghcr.io/yannh/kubeconform:latest

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

passed=0
failed=0

# Configs point at certificates the user brings; any valid pair satisfies the loader.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null

check() {
  label=$1; shift
  if output=$("$@" 2>&1); then
    passed=$((passed + 1)); echo "PASS  $label"
  else
    failed=$((failed + 1)); echo "FAIL  $label"; echo "$output" | sed 's/^/      /'
  fi
}

# One -v per certificate path a config mentions, each backed by the dummy pair.
cert_mounts() {
  grep -hE '^[[:space:]]*(ssl_certificate|ssl_certificate_key|tls)[[:space:]]+/' "$1" |
    grep -oE '/[^ ;]+' | sort -u | while read -r path; do
      case "$path" in
        *key*) echo "-v $work/key.pem:$path:ro" ;;
        *) echo "-v $work/cert.pem:$path:ro" ;;
      esac
    done
}

# nginx refuses to start when a static upstream name does not resolve.
upstream_hosts() {
  grep -hoE '^[[:space:]]*server +[A-Za-z0-9._-]+:[0-9]+' "$1" | sed -E 's/^[[:space:]]*server +//; s/:.*//' |
    sort -u | sed 's/^/--add-host /; s/$/:127.0.0.1/'
}

validate_caddy() {
  # shellcheck disable=SC2046
  docker run --rm -v "$1:/etc/caddy/Caddyfile:ro" $(cert_mounts "$1") "$caddy_image" \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
}

validate_nginx() {
  # shellcheck disable=SC2046
  docker run --rm -v "$1:/etc/nginx/nginx.conf:ro" $(cert_mounts "$1") $(upstream_hosts "$1") \
    "$nginx_image" nginx -t
}

validate_terraform() {
  # Copied so that init does not leave .terraform behind in the snapshots.
  copy="$work/tf-$(echo "$1" | tr / -)"
  cp -r "$snapshots/$1" "$copy"
  docker run --rm --user "$(id -u):$(id -g)" -v "$copy:/work" -w /work --entrypoint sh "$terraform_image" -c \
    'terraform init -backend=false -input=false >/dev/null && terraform validate && terraform fmt -check -recursive'
}

validate_overlay() {
  docker run --rm -v "$snapshots/$1:/w:ro" "$kubectl_image" kustomize "/w/overlays/$2" >"$work/rendered.yaml" &&
    docker run --rm -i "$kubeconform_image" -strict -summary - <"$work/rendered.yaml"
}

# A ClusterIssuer is a cert-manager CRD that kubeconform has no schema for, so it only
# checks that the manifest parses; the flag is not used for the overlays above.
validate_cluster_file() {
  docker run --rm -i "$kubeconform_image" -strict -ignore-missing-schemas -summary - <"$1"
}

while IFS= read -r local_file; do
  dir=$(dirname "$local_file")
  rel=${dir#"$snapshots"/}
  check "compose config  $rel" \
    docker compose --project-directory "$dir" -f "$dir/docker-compose.yml" -f "$local_file" config -q
  for file in "$dir"/*/Caddyfile "$dir"/*/Caddyfile.local; do
    [ -f "$file" ] && check "caddy validate  ${file#"$snapshots"/}" validate_caddy "$file"
  done
  for file in "$dir"/*/nginx.conf "$dir"/*/nginx.local.conf; do
    [ -f "$file" ] && check "nginx -t  ${file#"$snapshots"/}" validate_nginx "$file"
  done
done < <(find "$snapshots" -name docker-compose.local.yml | sort)

while IFS= read -r tf; do
  check "terraform  $(dirname "${tf#"$snapshots"/}")" validate_terraform "$(dirname "${tf#"$snapshots"/}")"
done < <(find "$snapshots" -path '*/terraform/versions.tf' | sort)

for overlay in "$snapshots"/*/k8s/overlays/*/; do
  [ -d "$overlay" ] || continue
  overlay=${overlay%/}
  k8s_dir=${overlay%/overlays/*}
  check "kustomize + kubeconform  ${overlay#"$snapshots"/}" \
    validate_overlay "${k8s_dir#"$snapshots"/}" "${overlay##*/}"
done

while IFS= read -r issuer; do
  check "kubeconform  ${issuer#"$snapshots"/}" validate_cluster_file "$issuer"
done < <(find "$snapshots" -path '*/cluster/cluster-issuer.yaml' | sort)

echo
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
