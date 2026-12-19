#!/usr/bin/env bash
# Build and copy the static site to a folder a web server serves. The folder comes from
# PUBLISH_DIR, or from ~/.config/engine-sim/publish-dir (one line) when it is not set.
set -euo pipefail
cd "$(dirname "$0")/.."
conf="${XDG_CONFIG_HOME:-$HOME/.config}/engine-sim/publish-dir"
dest="${PUBLISH_DIR:-$( [ -f "$conf" ] && head -n1 "$conf" || true )}"
[ -n "$dest" ] || { echo "Set PUBLISH_DIR or write the target folder in $conf" >&2; exit 1; }
npm run build
rsync -a --delete dist/ "$dest/"
echo "Published to $dest"
