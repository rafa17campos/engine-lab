#!/usr/bin/env bash
# Build and deploy the static site to Cloudflare as a Worker that only serves assets (the
# successor of Pages). Nothing Cloudflare-specific goes into the repository: the Worker's
# name, the account and the API token come from ~/.config/engine-sim/cloudflare.env, e.g.
#   CF_WORKER_NAME=engine-lab
#   CF_CUSTOM_DOMAIN=engine.example.com   (optional; its zone must be on the same account)
#   CF_ZONE_NAME=example.com   (optional; serve that domain through a zone route instead, so it
#       uses the zone's wildcard certificate and its name stays out of the public certificate
#       logs. It needs a proxied DNS record for the domain, e.g. AAAA 100::)
#   CLOUDFLARE_ACCOUNT_ID=...
#   CLOUDFLARE_API_TOKEN_FILE=~/.config/cloudflare/token
#   VITE_SOURCE_URL=https://github.com/you/engine-lab   (optional; the AGPL source link)
set -euo pipefail
cd "$(dirname "$0")/.."
conf="${XDG_CONFIG_HOME:-$HOME/.config}/engine-sim/cloudflare.env"
[ -f "$conf" ] || { echo "Write $conf (see this script's header)" >&2; exit 1; }
# shellcheck disable=SC1090
source "$conf"
export CLOUDFLARE_ACCOUNT_ID
[ -n "${VITE_SOURCE_URL:-}" ] && export VITE_SOURCE_URL
export CLOUDFLARE_API_TOKEN="$(cat "${CLOUDFLARE_API_TOKEN_FILE/#\~/$HOME}")"
export WRANGLER_SEND_METRICS=false
npm run build
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
routes=""
if [ -n "${CF_CUSTOM_DOMAIN:-}" ] && [ -n "${CF_ZONE_NAME:-}" ]; then
  routes="\"routes\": [{ \"pattern\": \"${CF_CUSTOM_DOMAIN}/*\", \"zone_name\": \"${CF_ZONE_NAME}\" }],"
elif [ -n "${CF_CUSTOM_DOMAIN:-}" ]; then
  routes="\"routes\": [{ \"pattern\": \"${CF_CUSTOM_DOMAIN}\", \"custom_domain\": true }],"
fi
cat > "$tmp/wrangler.jsonc" <<JSON
{
  "name": "${CF_WORKER_NAME}",
  ${routes}
  "compatibility_date": "2026-12-08",
  "assets": { "directory": "$PWD/dist", "not_found_handling": "single-page-application" }
}
JSON
# From the temporary folder, so wrangler finds no project to "configure" (it rewrites
# package.json and vite.config.ts when run from here).
(cd "$tmp" && npx -y wrangler@4 deploy --config "$tmp/wrangler.jsonc")
