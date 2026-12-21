#!/usr/bin/env bash
# The dependency dry run uses the pinned driver's package list without updating apt.
set -euo pipefail

# A slow mirror can take minutes to deliver the browsers' system packages. Downloading them first
# keeps a stall away from dpkg: a download cut off by the time limit resumes on the next attempt,
# while dpkg cut off halfway through an upgrade leaves packages that only `apt-get -f install`
# can repair. The install then runs from the local archive, with little or nothing left to fetch.
DEPS_ATTEMPT_SECONDS=120
DEPS_ATTEMPTS=3

browsers=()
for argument in "$@"; do
  case "$argument" in
    --only-shell|--no-shell) ;;
    *) browsers+=("$argument") ;;
  esac
done

# Runs playwright's own `apt-get update && apt-get install` as root, so a stalled apt never
# outlives the attempt holding its lock. Extra arguments are environment assignments for apt.
install_deps() {
  sudo env "PATH=$PATH" DEBIAN_FRONTEND=noninteractive "$@" \
    timeout --kill-after=15 "$DEPS_ATTEMPT_SECONDS" \
    bunx --no-install playwright install-deps "${browsers[@]}"
}

# Finishes an install a previous attempt left half done.
repair_packages() {
  # dpkg fails on exactly the unmet dependencies `apt-get -f install` repairs, so both always run.
  if ! sudo timeout --kill-after=15 "$DEPS_ATTEMPT_SECONDS" dpkg --configure -a; then
    echo "Browser system package configure failed or stalled; repairing dependencies." >&2
  fi
  if ! sudo env DEBIAN_FRONTEND=noninteractive timeout --kill-after=15 "$DEPS_ATTEMPT_SECONDS" \
    apt-get install -f -y --no-install-recommends; then
    echo "Browser system package repair failed or stalled; retrying anyway." >&2
  fi
}

if ! bunx --no-install playwright install-deps --dry-run "${browsers[@]}"; then
  download_only=$(mktemp)
  printf 'APT::Get::Download-Only "true";\n' > "$download_only"
  for attempt in $(seq "$DEPS_ATTEMPTS"); do
    if install_deps "APT_CONFIG=$download_only"; then
      break
    fi
    if [ "$attempt" -eq "$DEPS_ATTEMPTS" ]; then
      echo "::error::Browser system packages did not download in $DEPS_ATTEMPTS attempts." >&2
      exit 1
    fi
    echo "Browser system package download attempt $attempt failed or stalled; resuming." >&2
    # Packages an earlier install left half done fail even a download.
    repair_packages
  done
  for attempt in $(seq "$DEPS_ATTEMPTS"); do
    if install_deps; then
      break
    fi
    if [ "$attempt" -eq "$DEPS_ATTEMPTS" ]; then
      echo "::error::Browser system packages did not install in $DEPS_ATTEMPTS attempts." >&2
      exit 1
    fi
    echo "Browser system package install attempt $attempt failed or stalled; repairing and retrying." >&2
    repair_packages
  done
fi
exec bunx --no-install playwright install "$@"
