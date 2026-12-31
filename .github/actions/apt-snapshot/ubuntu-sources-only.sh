#!/usr/bin/env bash
# Drops the vendor sources (Microsoft, Google) the runner images add: no job installs from them, and
# `apt-get update` fails when any one source does.
set -euo pipefail

sources=/etc/apt/sources.list.d
if [ ! -f "$sources/ubuntu.sources" ]; then
  echo "::warning::$sources/ubuntu.sources is missing; keeping every apt source."
  exit 0
fi
sudo find "$sources" -type f ! -name ubuntu.sources -delete
