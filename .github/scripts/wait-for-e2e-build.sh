#!/usr/bin/env bash
# Blocks until this run's `build (e2e)` job finishes, so an e2e job can check out, install and
# migrate while the build runs instead of after it. Exits 0 only when that job succeeded; a failed,
# cancelled or skipped build, a missing or duplicated build job, or an API that keeps failing exits
# non-zero. The job's own timeout bounds the wait.
#
# Each poll asks the run's check suite for the build's check run by name, a one-row response. The
# run's full job listing is large enough that GitHub answers it with 502s while Actions is degraded,
# which failed every e2e job of every run at once. A failed poll is retried, and a build check run
# that has not been created yet gets a few polls to appear.
#
# Usage: wait-for-e2e-build.sh (reads GITHUB_REPOSITORY and GITHUB_RUN_ID; needs `actions: read`
# and `checks: read`)
set -euo pipefail

: "${GITHUB_REPOSITORY:?}"
: "${GITHUB_RUN_ID:?}"

poll_seconds=${E2E_BUILD_POLL_SECONDS:-10}
max_api_failures=6
max_missing_polls=6
api_failures=0
missing_polls=0
started=$SECONDS

api_failed() {
  api_failures=$((api_failures + 1))
  if [ "$api_failures" -ge "$max_api_failures" ]; then
    echo "::error::Could not read this run's build status $api_failures times in a row."
    exit 1
  fi
  echo "::warning::Could not read this run's build status; trying again."
  sleep "$poll_seconds"
}

while :; do
  suite_id=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" --jq '.check_suite_id // empty') ||
    suite_id=""
  [ -n "$suite_id" ] && break
  api_failed
done
api_failures=0

# Called from ci.yml or validation.yml the name carries a `checks / ` prefix; a directly dispatched
# checks run has none. Both are asked until one answers, then only that one: every e2e job of every
# concurrent run polls through the repository's one API budget, and asking for both names on each
# poll spent it twice as fast (a busy merge queue ran it out and failed every e2e job of a run).
# `filter=latest` keeps only the newest attempt, so re-running only a failed e2e job still sees the
# build an earlier attempt finished.
build_names=('checks%20%2F%20build%20(e2e)' 'build%20(e2e)')
# Sets `state` (one "<status> <conclusion>" line per matching check run) in this shell, not a
# subshell, so narrowing `build_names` lasts.
build_state() {
  local name rows found=()
  state=''
  for name in "${build_names[@]}"; do
    rows=$(gh api "repos/$GITHUB_REPOSITORY/check-suites/$suite_id/check-runs?check_name=$name&filter=latest&per_page=10" \
      --jq '.check_runs[] | "\(.status) \(.conclusion // "")"') || return 1
    if [ -n "$rows" ]; then
      found+=("$name")
      state+="$rows"$'\n'
    fi
  done
  if [ "${#found[@]}" -eq 1 ]; then build_names=("${found[0]}"); fi
  return 0
}

while :; do
  if ! build_state; then
    api_failed
    continue
  fi
  api_failures=0
  matches=$(printf '%s' "$state" | grep -c . || true)
  if [ "$matches" -eq 0 ] && [ "$missing_polls" -lt "$max_missing_polls" ]; then
    missing_polls=$((missing_polls + 1))
    sleep "$poll_seconds"
    continue
  fi
  if [ "$matches" -ne 1 ]; then
    echo "::error::Expected one build (e2e) job in this run, found $matches."
    exit 1
  fi
  read -r status conclusion <<< "$state"
  if [ "$status" = completed ]; then
    if [ "$conclusion" = success ]; then
      echo "build (e2e) finished; waited $((SECONDS - started))s"
      exit 0
    fi
    echo "::error::build (e2e) finished with '$conclusion'; there is no build to test."
    exit 1
  fi
  sleep "$poll_seconds"
done
