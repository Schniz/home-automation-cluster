#!/usr/bin/env bash
#
# Bootstrap for GARM: admin user, GitHub PAT, and one Proxmox runner pool per
# repository. Run it on the host after ansible/garm/main.yaml and after the
# Caddy route for the webhook exists.
#
# The elevated runner is the existing host runner, registered to
# Schniz/home-automation-cluster with the "home" label. This script never adds
# that repository. It only provisions disposable Proxmox VMs for scoped repos.
#
# Required:
#   GH_PAT               PAT with repo + admin:repo_hook (for webhook management)
#   GARM_ADMIN_PASSWORD  password for the GARM admin user
#                        (or GARM_ADMIN_PASSWORD_FILE, a file with the password)
#   SCOPED_REPOS         comma-separated owner/name list for scoped runners
#
# Optional:
#   GARM_URL             API base      (default http://127.0.0.1:9999)
#   GARM_WEBHOOK_URL     public base   (default https://garm.home.hagever.com)
#   GARM_HOST_IP         IP runner VMs use to reach GARM (default 192.168.31.38)
#   RUNNER_LABELS        (default self-hosted,scoped)
#   MIN_IDLE_RUNNERS     (default 0)
#   MAX_RUNNERS          (default 4)
#   PROXMOX_FLAVOR       (default medium)
#   PROXMOX_IMAGE        (default default)
#   PROXMOX_ARCH         (default amd64)
set -euo pipefail

: "${GH_PAT:?set GH_PAT to a PAT with repo and admin:repo_hook}"
if [ -n "${GARM_ADMIN_PASSWORD_FILE:-}" ]; then
  GARM_ADMIN_PASSWORD="$(cat "$GARM_ADMIN_PASSWORD_FILE")"
fi
: "${GARM_ADMIN_PASSWORD:?set GARM_ADMIN_PASSWORD or GARM_ADMIN_PASSWORD_FILE}"
: "${SCOPED_REPOS:?set SCOPED_REPOS to a comma-separated owner/name list}"

scoped_repos="$SCOPED_REPOS"
garm_url="${GARM_URL:-http://127.0.0.1:9999}"
webhook_url="${GARM_WEBHOOK_URL:-https://garm.home.hagever.com}"
garm_host_ip="${GARM_HOST_IP:-192.168.31.38}"
labels="${RUNNER_LABELS:-self-hosted,scoped}"
min_idle="${MIN_IDLE_RUNNERS:-0}"
max_runners="${MAX_RUNNERS:-4}"
proxmox_flavor="${PROXMOX_FLAVOR:-medium}"
proxmox_image="${PROXMOX_IMAGE:-default}"
proxmox_arch="${PROXMOX_ARCH:-amd64}"

password_file="$(mktemp)"
trap 'rm -f "$password_file"' EXIT
printf '%s' "$GARM_ADMIN_PASSWORD" > "$password_file"

if ! garm-cli profile list 2>/dev/null | grep "garm-local" >/dev/null; then
  garm-cli init \
    --name garm-local \
    --url "$garm_url" \
    --username admin \
    --email admin@example.com \
    --password-file "$password_file" \
    --metadata-url "http://${garm_host_ip}:9999/api/v1/metadata" \
    --callback-url "http://${garm_host_ip}:9999/api/v1/callbacks" \
    --webhook-url "${webhook_url}/webhooks"
fi
garm-cli profile switch garm-local >/dev/null

# Existing profiles may still point at an old metadata address. Proxmox VMs
# reach GARM over the LAN.
garm-cli controller update \
  --metadata-url "http://${garm_host_ip}:9999/api/v1/metadata" \
  --callback-url "http://${garm_host_ip}:9999/api/v1/callbacks"

if ! garm-cli github credentials list 2>/dev/null | grep "github-pat" >/dev/null; then
  garm-cli github credentials add \
    --name github-pat \
    --description "PAT for runner management" \
    --auth-type pat \
    --pat-oauth-token "$GH_PAT" \
    --endpoint github.com
fi

IFS=',' read -r -a repos <<< "$scoped_repos"
for full in "${repos[@]}"; do
  full="${full// /}"
  if [ -z "$full" ]; then
    continue
  fi

  if ! garm-cli repo list 2>/dev/null | grep "${full##*/}" >/dev/null; then
    garm-cli repo add \
      --owner "${full%%/*}" \
      --name "${full##*/}" \
      --credentials github-pat \
      --random-webhook-secret \
      --install-webhook \
      --pool-balancer-type pack
  fi

  if ! garm-cli pool list --repo "$full" 2>/dev/null | grep "proxmox" >/dev/null; then
    garm-cli pool add \
      --repo "$full" \
      --enabled \
      --provider-name proxmox \
      --flavor "$proxmox_flavor" \
      --image "$proxmox_image" \
      --max-runners "$max_runners" \
      --min-idle-runners "$min_idle" \
      --os-arch "$proxmox_arch" \
      --os-type linux \
      --tags "$labels" \
      --extra-specs-file /etc/garm/runner-proxmox-extra-specs.json
  fi

  echo "scoped pool ready for ${full}"
done

echo "done. Check the pools and runners with:"
echo "  garm-cli pool list"
echo "  garm-cli runner list"
