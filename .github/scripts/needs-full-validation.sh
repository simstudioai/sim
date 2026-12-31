#!/usr/bin/env bash
# Decides whether a push needs a full validation, and writes `full=true` or `full=false` to
# GITHUB_OUTPUT. `false` only when the push landed one pull request whose merge-queue run passed (the
# deploy gate's rule) and the newest finished full validation of staging, started in the last four
# hours, passed. The queue runs only the suites a diff can affect; the periodic full run is what
# catches one it wrongly left out. Anything unknown runs everything.
#
# A first attempt still running is not a pass, but it does not undo an earlier one either: if it
# fails it is red itself, and the next push runs in full. So while no full run has passed in the last
# four hours, every push runs in full until one finishes. An unfinished re-run does count against
# skipping: it hides the result, often a failure, of the attempt before it.
#
# Usage: needs-full-validation.sh (needs `actions: read` and `checks: read`)
set -euo pipefail

: "${GITHUB_OUTPUT:?}"
: "${GITHUB_RUN_ID:?}"
: "${GITHUB_RUN_ATTEMPT:?}"
# shellcheck source=.github/scripts/push-validation.sh
source "$(dirname "${BASH_SOURCE[0]}")/push-validation.sh"

max_age_seconds=$((4 * 60 * 60))

decide() {
  echo "full=$1" >> "$GITHUB_OUTPUT"
  if [ "$1" = true ]; then echo "Full validation: $2"; else echo "Validation skipped: $2"; fi |
    tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
}

[ "$GITHUB_REF_NAME" = staging ] || decide true "only staging pushes may skip it."
# Skipping here would turn a failed full run green without running anything.
[ "$GITHUB_RUN_ATTEMPT" = 1 ] || decide true "someone re-ran this run."

queue_run=$(passed_queue_run)
[ -n "$queue_run" ] || decide true "no passed merge-queue run covers exactly this push."

since=$(($(date +%s) - max_age_seconds))
# shellcheck disable=SC2016 # jq variables
if ! listing=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/validation.yml/runs" --method GET \
  -f event=push -f branch=staging -f created=">=$(jq -nr "$since | todate")" -F per_page=100) ||
  ! finished=$(query -r --argjson since "$since" --argjson run_id "$GITHUB_RUN_ID" "$branch_validation"'
    if (.workflow_runs | type) != "array" or .total_count != (.workflow_runs | length)
    then error("Incomplete run listing") else .workflow_runs end
    | map(select(branch_validation and .id < $run_id
        and (.status == "completed" or .run_attempt > 1)
        and (.created_at | fromdate) >= $since))
    | sort_by(.id) | reverse[]
      | [.id, .check_suite_id, if .status == "completed" then .conclusion else "unfinished re-run" end]
      | @tsv' <<< "$listing"); then
  decide true "could not list recent validations."
fi

while IFS=$'\t' read -r run_id suite_id conclusion; do
  [ -n "$run_id" ] || continue
  [ "$conclusion" = success ] || decide true "the last one, run $run_id ($conclusion), did not pass."
  checks=$(checks_conclusion "$suite_id") || decide true "could not tell whether run $run_id ran its checks."
  case "$checks" in
    skipped) ;;
    success) decide false "merge-queue run $queue_run passed, and so did full validation $run_id." ;;
    *) decide true "run $run_id's checks ended with '$checks'." ;;
  esac
done <<< "$finished"

decide true "none has passed on staging in the last four hours."
