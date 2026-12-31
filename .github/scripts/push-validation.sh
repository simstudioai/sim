#!/usr/bin/env bash
# What GitHub's API says about a push that reached staging or main. Sourced by the deploy gate
# (wait-for-push-checks.sh) and by the decision to skip a full validation
# (needs-full-validation.sh), so the two can never disagree on what counts as passed.

: "${GITHUB_REPOSITORY:?}"
: "${GITHUB_REPOSITORY_ID:?}"
: "${GITHUB_REF_NAME:?}"
: "${GITHUB_SHA:?}"

query() {
  jq --arg repo "$GITHUB_REPOSITORY" --arg branch "$GITHUB_REF_NAME" \
    --arg sha "$GITHUB_SHA" --argjson repo_id "$GITHUB_REPOSITORY_ID" "$@"
}

# jq definition: a push run of validation.yml on this branch of this repository.
# shellcheck disable=SC2034 # read by the scripts that source this file
branch_validation=$(cat <<'JQ'
  def branch_validation:
    .path == ".github/workflows/validation.yml"
    and .event == "push"
    and .head_branch == $branch
    and .repository.full_name == $repo
    and .repository.id == $repo_id
    and .head_repository.full_name == $repo
    and .head_repository.id == $repo_id
    and (.id | type == "number" and . > 0 and floor == .)
    and (.workflow_id | type == "number" and . > 0 and floor == .);
JQ
)

# Prints the id of the merge-queue `ci` run that already checked everything this push added, or
# nothing. A staging or main push that lands one pull request (on main, the release) is the commit
# its queue run checked, and that run chose its suites from the diff against the commit the push
# replaced (PUSH_BEFORE). Nothing is printed for a push landing a group (the head's run chose suites
# from the previous entry only), a direct push, or a listing that failed or did not parse.
passed_queue_run() {
  if [ "$GITHUB_REF_NAME" != staging ] && [ "$GITHUB_REF_NAME" != main ]; then return 0; fi
  local found
  # shellcheck disable=SC2016 # jq variables
  found=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs" --method GET \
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
    | first | .id // empty') || found=''
  printf '%s' "$found"
}

# Prints the conclusion of a validation run's `checks / ci` job, or `skipped` when the run has no
# such job: validation.yml skips the whole reusable workflow, which leaves one check named `checks`,
# and the run still concludes `success`. Fails when the API does, or on any other answer. Asks for
# the one check by name because the run's full job listing gets 502s while Actions is degraded.
#
# Usage: checks_conclusion <check-suite-id>
checks_conclusion() {
  gh api "repos/$GITHUB_REPOSITORY/check-suites/$1/check-runs?check_name=checks%20%2F%20ci&filter=latest&per_page=10" |
    jq -er '
      if .total_count != (.check_runs | length)
      then error("Incomplete check listing")
      elif .check_runs == [] then "skipped"
      elif (.check_runs | length) == 1 and .check_runs[0].name == "checks / ci"
        and .check_runs[0].app.slug == "github-actions"
      then .check_runs[0].conclusion // "unfinished"
      else error("Ambiguous checks / ci job") end'
}
