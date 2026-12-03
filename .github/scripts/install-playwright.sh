#!/usr/bin/env bash
# The dependency dry run uses the pinned driver's package list without updating apt.
set -euo pipefail

# A healthy apt install takes under a minute. A stalled mirror download otherwise holds the
# install, and with it the whole suite step's budget, with no output: apt's inactivity timeout
# misses a download that trickles. Each retry resumes apt's partial downloads.
DEPS_ATTEMPT_SECONDS=120
DEPS_ATTEMPTS=3

browsers=()
for argument in "$@"; do
  case "$argument" in
    --only-shell|--no-shell) ;;
    *) browsers+=("$argument") ;;
  esac
done

if ! bunx --no-install playwright install-deps --dry-run "${browsers[@]}"; then
  for attempt in $(seq "$DEPS_ATTEMPTS"); do
    if timeout --kill-after=15 "$DEPS_ATTEMPT_SECONDS" \
      bunx --no-install playwright install-deps "${browsers[@]}"; then
      break
    fi
    if [ "$attempt" -eq "$DEPS_ATTEMPTS" ]; then
      echo "::error::Browser system packages did not install in $DEPS_ATTEMPTS attempts." >&2
      exit 1
    fi
    echo "Browser system package install attempt $attempt failed or stalled; retrying." >&2
    # An attempt cut off while dpkg was unpacking leaves it interrupted, which blocks the retry.
    if ! timeout --kill-after=15 "$DEPS_ATTEMPT_SECONDS" sudo dpkg --configure -a; then
      echo "Browser system package recovery failed or stalled; retrying anyway." >&2
    fi
  done
fi
exec bunx --no-install playwright install "$@"
