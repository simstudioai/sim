#!/usr/bin/env bash
set -euo pipefail

# shellcheck source=.github/scripts/push-validation.sh
source "$(dirname "${BASH_SOURCE[0]}")/push-validation.sh"

provenance="$branch_validation
  def trusted: branch_validation and .head_sha == \$sha;"

# Exits 0 when this commit's merge-queue run already covers the push. Anything else waits for
# validation below.
admit_queue_run() {
  local queue_run
  queue_run=$(passed_queue_run)
  if [ -n "$queue_run" ]; then
    echo "Merge queue run $queue_run passed for $GITHUB_SHA."
    exit 0
  fi
}
admit_queue_run

# GitHub's filtered run listing can lag a push by minutes, and can briefly return a page that
# disagrees with its own count: both mean "not listed yet", so poll again rather than fail.
run_id=''
deadline=$((SECONDS + 600))
while [ "$SECONDS" -lt "$deadline" ]; do
  response=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs" --method GET \
    -f event=push -f branch="$GITHUB_REF_NAME" -f head_sha="$GITHUB_SHA" -F per_page=100)
  selection=$(query "$provenance
    if (.workflow_runs | type) != \"array\" or .total_count != (.workflow_runs | length)
    then empty else .workflow_runs end
    | map(select(trusted))
    | if length > 1 then error(\"Ambiguous matching push validations\")
      elif length == 1 then .[0] | [.id, .workflow_id, .check_suite_id] | @tsv
      else empty end" -r <<< "$response")
  if [ -n "$selection" ]; then
    IFS=$'\t' read -r run_id workflow_id suite_id <<< "$selection"
    break
  fi
  sleep 10
done

if [ -z "$run_id" ]; then
  echo '::error::No trusted push validation appeared for this exact commit.' >&2
  exit 1
fi

gh run watch "$run_id" --repo "$GITHUB_REPOSITORY" --exit-status --interval 30 --compact
response=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run_id")
query -e --argjson run_id "$run_id" --argjson workflow_id "$workflow_id" "$provenance
  trusted and .id == \$run_id and .workflow_id == \$workflow_id
  and .status == \"completed\" and .conclusion == \"success\"" <<< "$response" > /dev/null

# One failed request must not fail the deploy of a commit whose validation passed.
checks=''
for _ in 1 2 3 4 5 6; do
  checks=$(checks_conclusion "$suite_id") && break
  checks=''
  sleep 10
done
if [ -z "$checks" ]; then
  echo "::error::Could not read whether push validation $run_id ran its checks. Re-run this job." >&2
  exit 1
fi
if [ "$checks" = success ]; then
  echo "Push validation $run_id passed for $GITHUB_SHA."
  exit 0
fi

# A validation that skipped its checks proves nothing itself. It skips only for a passed merge-queue
# run, so the first look above missed that run: only finding it now admits the push.
if [ "$checks" = skipped ]; then
  for _ in 1 2 3 4 5 6; do
    admit_queue_run
    sleep 10
  done
  echo "::error::Push validation $run_id skipped its checks because a merge-queue run had passed, but GitHub did not return that run for $GITHUB_SHA. Re-run this job to look again." >&2
  exit 1
fi
echo "::error::Push validation $run_id's checks ended with '$checks'." >&2
exit 1
