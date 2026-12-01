#!/usr/bin/env bash
# The dependency dry run uses the pinned driver's package list without updating apt.
#
# PLAYWRIGHT_APT_CACHE names a directory of .deb files kept between runs (the workflow restores it
# per runner image and browser set). With it, missing system libraries install from those files
# without reaching an Ubuntu mirror, whose stalls have held a suite in this step for 16 minutes.
# A cold or incomplete cache falls back to `install-deps`, then stores what apt downloaded and
# writes `$cache/.updated`, which tells the workflow to save the cache under a new key.
set -euo pipefail

started=$SECONDS

browsers=()
for argument in "$@"; do
  case "$argument" in
    --only-shell|--no-shell) ;;
    *) browsers+=("$argument") ;;
  esac
done

deps_present() {
  bunx --no-install playwright install-deps --dry-run "${browsers[@]}" > /dev/null 2>&1
}

# dpkg, not apt: apt prefers a repository copy of a package whose version matches a cached file
# and fetches it. The cache key pins the runner image, so the files are the exact set apt
# installed there, and dpkg resolves their dependencies among themselves without the network.
# Removes the archives dpkg names under "Errors were encountered while processing:" (a .deb path
# or a package name), so the cache keeps every file that installed and loses only those that failed.
drop_failed_archives() {
  local entry
  printf '%s\n' "$1" | sed -n '/^Errors were encountered while processing:/,$p' | tail -n +2 |
    sed 's/^[[:space:]]*//' | while IFS= read -r entry; do
      case "$entry" in
        *.deb) rm -f "$entry" ;;
        ?*) rm -f "$cache/${entry%%:*}"_*.deb ;;
      esac
    done
}

install_from_cache() {
  [ -n "$cache" ] && compgen -G "$cache/*.deb" > /dev/null || return 1
  # Snap transitional packages (Ubuntu's firefox, for one) install snapd and fail offline; a
  # cache saved before they were excluded still carries them.
  rm -f "$cache"/*snap*.deb
  local output
  if ! output=$(sudo DEBIAN_FRONTEND=noninteractive dpkg -i "$cache"/*.deb 2>&1); then
    printf '%s\n' "$output" | tail -n 5 | sed 's/^/Cache install failed: /'
    drop_failed_archives "$output"
    dpkg_failed=true
    return 1
  fi
  deps_present
}

cache=${PLAYWRIGHT_APT_CACHE:-}
dpkg_failed=false
if ! deps_present; then
  if install_from_cache; then
    echo "Installed system dependencies from $cache"
  else
    # Only a failed dpkg run leaves packages half-configured; apt must finish or remove them
    # before install-deps can install anything.
    if [ "$dpkg_failed" = true ]; then
      sudo DEBIAN_FRONTEND=noninteractive apt-get -f install -y > /dev/null
    fi
    bunx --no-install playwright install-deps "${browsers[@]}"
    if [ -n "$cache" ] && compgen -G '/var/cache/apt/archives/*.deb' > /dev/null; then
      mkdir -p "$cache"
      find /var/cache/apt/archives -maxdepth 1 -name '*.deb' ! -name '*snap*' -exec cp {} "$cache"/ \;
      touch "$cache/.updated"
      echo "Stored $(find "$cache" -name '*.deb' | wc -l) packages in $cache"
    elif [ -n "$cache" ]; then
      echo "::warning::apt kept no downloaded packages; nothing to cache for the next run."
    fi
  fi
fi
bunx --no-install playwright install "$@"
echo "Browser install took $((SECONDS - started))s"
