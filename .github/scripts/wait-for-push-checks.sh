#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_REPOSITORY:?}"
: "${GITHUB_REPOSITORY_ID:?}"
: "${GITHUB_REF_NAME:?}"
: "${GITHUB_SHA:?}"

provenance=$(cat <<'JQ'
  def trusted:
    .path == ".github/workflows/validation.yml"
    and .event == "push"
    and .head_sha == $sha
    and .head_branch == $branch
    and .repository.full_name == $repo
    and .repository.id == $repo_id
    and .head_repository.full_name == $repo
    and .head_repository.id == $repo_id
    and (.id | type == "number" and . > 0 and floor == .)
    and (.workflow_id | type == "number" and . > 0 and floor == .);
JQ
)

query() {
  jq --arg repo "$GITHUB_REPOSITORY" --arg branch "$GITHUB_REF_NAME" \
    --arg sha "$GITHUB_SHA" --argjson repo_id "$GITHUB_REPOSITORY_ID" "$@"
}

# A staging or main push that lands one pull request (on main, the release) is the commit its
# merge-queue `ci` run checked, and that run chose its suites from the diff against the commit the
# push replaced, so it already covers everything this deployment adds. Admit it without waiting for validation to repeat it.
# Anything else waits for validation below: a push landing a group (the head's run chose suites
# from the previous entry only), a direct push, a listing that failed or did not parse.
#
# With QUEUE_RUN_ONLY=true the script only reports that admission as `queue_run=<id>` (empty when
# none qualifies) and never waits: validation.yml skips its own run on exactly the pushes this
# admits, and runs on every push it would otherwise wait for.
queue_run=''
if [ "$GITHUB_REF_NAME" = staging ] || [ "$GITHUB_REF_NAME" = main ]; then
  queue_run=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs" --method GET \
    -f event=merge_group -f head_sha="$GITHUB_SHA" -F per_page=100 |
    query -r --arg before "${PUSH_BEFORE:-}" '
    if (.workflow_runs | type) != "array" or .total_count != (.workflow_runs | length)
    then empty else .workflow_runs end
    | map(select(
        .path == ".github/workflows/ci.yml"
        and .event == "merge_group"
        and .head_sha == $sha
        and ($before | test("^[0-9a-f]{40}$"))
        and (.head_branch | type == "string"
          and test("^gh-readonly-queue/" + $branch + "/pr-[0-9]+-" + $before + "$"))
        and .repository.full_name == $repo
        and .repository.id == $repo_id
        and .head_repository.full_name == $repo
        and .head_repository.id == $repo_id
        and .conclusion == "success"
        and (.id | type == "number" and . > 0 and floor == .)))
    | first | .id // empty') || queue_run=''
fi

if [ "${QUEUE_RUN_ONLY:-}" = true ]; then
  echo "queue_run=$queue_run"
  exit 0
fi

if [ -n "$queue_run" ]; then
  echo "Merge queue run $queue_run passed for $GITHUB_SHA."
  exit 0
fi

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
      elif length == 1 then .[0] | [.id, .workflow_id] | @tsv
      else empty end" -r <<< "$response")
  if [ -n "$selection" ]; then
    IFS=$'\t' read -r run_id workflow_id <<< "$selection"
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
echo "Push validation $run_id passed for $GITHUB_SHA."
