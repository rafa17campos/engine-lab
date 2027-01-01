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
# The CI does the same on every change to main, once the tests pass (.github/workflows/ci.yml).
# There the settings come from the environment, and:
#   --built                    publishes dist/ as it is, instead of building it
#   CF_KEEP_ADDRESSES=1        leaves the Worker's addresses (routes, workers.dev) as they are, so
#                              the token needs no more than to edit that one Worker
set -euo pipefail
cd "$(dirname "$0")/.."
conf="${XDG_CONFIG_HOME:-$HOME/.config}/engine-sim/cloudflare.env"
if [ -z "${CF_WORKER_NAME:-}" ]; then
  [ -f "$conf" ] || { echo "Write $conf (see this script's header)" >&2; exit 1; }
  # shellcheck disable=SC1090
  source "$conf"
fi
export CLOUDFLARE_ACCOUNT_ID
[ -n "${VITE_SOURCE_URL:-}" ] && export VITE_SOURCE_URL
[ -n "${CLOUDFLARE_API_TOKEN:-}" ] || CLOUDFLARE_API_TOKEN="$(cat "${CLOUDFLARE_API_TOKEN_FILE/#\~/$HOME}")"
export WRANGLER_SEND_METRICS=false
if [ "${1:-}" = --built ]; then
  [ -f dist/index.html ] || { echo "There is no dist/ to publish" >&2; exit 1; }
else
  npm run build
fi
# wrangler and all it brings, at the versions of its lock file and without install scripts
npm ci --prefix scripts/cloudflare --ignore-scripts --no-audit --no-fund
wrangler="$PWD/scripts/cloudflare/node_modules/.bin/wrangler"
export CLOUDFLARE_API_TOKEN   # only now: nothing but wrangler gets to see it
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
routes=""
if [ -n "${CF_KEEP_ADDRESSES:-}" ]; then
  # without these, wrangler turns workers.dev on when there are no routes here
  routes='"workers_dev": false, "preview_urls": false,'
elif [ -n "${CF_CUSTOM_DOMAIN:-}" ] && [ -n "${CF_ZONE_NAME:-}" ]; then
  routes="\"routes\": [{ \"pattern\": \"${CF_CUSTOM_DOMAIN}/*\", \"zone_name\": \"${CF_ZONE_NAME}\" }],"
elif [ -n "${CF_CUSTOM_DOMAIN:-}" ]; then
  routes="\"routes\": [{ \"pattern\": \"${CF_CUSTOM_DOMAIN}\", \"custom_domain\": true }],"
fi
# A file that is not there answers 404, not the page: the app has no other address than its own, and
# an open page that asks for a file of the version before has to find out that it is gone.
cat > "$tmp/wrangler.jsonc" <<JSON
{
  "name": "${CF_WORKER_NAME}",
  ${routes}
  "compatibility_date": "2026-12-08",
  "assets": { "directory": "$PWD/dist", "not_found_handling": "none" }
}
JSON
# From the temporary folder, so wrangler finds no project to "configure" (it rewrites
# package.json and vite.config.ts when run from here).
(cd "$tmp" && "$wrangler" deploy --config "$tmp/wrangler.jsonc" ${WRANGLER_DRY_RUN:+--dry-run})
