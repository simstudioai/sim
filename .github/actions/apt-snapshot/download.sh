#!/usr/bin/env bash
# Downloads the archives of one package set that this image lacks or holds an older version of into
# ~/apt-snapshot. Usage: download.sh <chromium|webkit>
set -euo pipefail
shopt -s nullglob

here=$(dirname "${BASH_SOURCE[0]}")
download_only=/etc/apt/apt.conf.d/99-download-only
bash "$here/ubuntu-sources-only.sh"
sudo apt-get clean
printf 'APT::Get::Download-Only "true";\n' | sudo tee "$download_only" > /dev/null
playwright=$(jq -er '.devDependencies["@playwright/test"]' "$here/../../../apps/sim/package.json")
bunx "playwright@$playwright" install-deps "$1"
sudo rm "$download_only"

mkdir -p "$HOME/apt-snapshot"
archives=(/var/cache/apt/archives/*.deb)
if [ "${#archives[@]}" -gt 0 ]; then cp "${archives[@]}" "$HOME/apt-snapshot/"; fi
sudo apt-get clean
