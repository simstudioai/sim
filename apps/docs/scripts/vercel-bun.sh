#!/usr/bin/env bash
# Runs a Bun command for the docs project's Vercel install and build (vercel.json) under the Bun
# release the root `packageManager` pins, as CI and every image do. Vercel's build container has
# its own, older Bun release (1.3.x), on which `compile-content.ts`'s worker threads can hang
# until the build limit. `bunx bun@<version> run` puts the pinned release first on PATH, so the
# `bun` calls inside package scripts use it too.
set -euo pipefail

manifest="$(dirname "$0")/../../../package.json"
version=$(sed -n 's/^ *"packageManager": *"bun@\([^"]*\)".*/\1/p' "$manifest")
if [[ -z "$version" ]]; then
  echo "No bun@<version> packageManager pin in $manifest" >&2
  exit 1
fi
exec bunx "bun@${version}" "$@"
