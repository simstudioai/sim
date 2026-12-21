#!/usr/bin/env bash
# The system libraries Electron and its virtual display need. Both runner images ship all of them,
# so apt reaches a mirror only when one is missing.
set -euo pipefail

install_libraries() {
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-upgrade xvfb libgtk-3-0t64 libnss3 \
    libasound2t64 libgbm1 libxss1 libxtst6 libatk-bridge2.0-0t64 libxkbcommon0 > /dev/null
}

if ! install_libraries; then
  bash "$(dirname "${BASH_SOURCE[0]}")/../actions/apt-snapshot/ubuntu-sources-only.sh"
  sudo apt-get update -q
  install_libraries
fi
