#!/usr/bin/env bash
# Copies the app image a staging merge-queue run built for this exact commit
# (`.github/workflows/app-image-candidate.yml`) into the app repository under the commit SHA, and
# writes `reused=true` to GITHUB_OUTPUT so the push skips its own build. Writes `reused=false`, and
# the push builds as before, when no candidate run exists for this commit, the run did not
# succeed, it is still running at the deadline, or the run listing fails. A failed copy fails the
# job: a candidate that was built but can't be copied is a fault to fix, not a reason to rebuild.
#
# Only a successful run of that workflow, for a merge_group event on a staging queue ref of this
# repository, counts. Candidate tags are immutable, so that run's push succeeded only if no one
# had pushed the tag before it, and no one can replace it afterwards: the tag names the image the
# trusted run built.
set -euo pipefail

: "${GITHUB_REPOSITORY:?}"
: "${GITHUB_REPOSITORY_ID:?}"
: "${GITHUB_SHA:?}"
: "${GITHUB_OUTPUT:?}"
: "${REGISTRY:?}"
: "${APP_REPO:?}"
CANDIDATE_REPO="${CANDIDATE_REPO:-}"
# A run still going after about one build's length is unlikely to finish sooner than a rebuild.
WAIT_SECONDS="${WAIT_SECONDS:-420}"
POLL_SECONDS="${POLL_SECONDS:-15}"

decide() {
  echo "reused=$1" >> "$GITHUB_OUTPUT"
}

if [ -z "$CANDIDATE_REPO" ]; then
  echo 'No candidate repository is configured; building the image.'
  decide false
  exit 0
fi

# `success` when a trusted candidate run for this commit succeeded, `pending` when one is still
# running, otherwise empty. A listing that failed, did not parse or disagrees with its own count
# also yields empty, so the push builds.
candidate_state() {
  gh api "repos/$GITHUB_REPOSITORY/actions/runs" --method GET \
    -f event=merge_group -f head_sha="$GITHUB_SHA" -F per_page=100 |
    jq -r --arg repo "$GITHUB_REPOSITORY" --argjson repo_id "$GITHUB_REPOSITORY_ID" \
      --arg sha "$GITHUB_SHA" '
      if (.workflow_runs | type) != "array" or .total_count != (.workflow_runs | length)
      then empty else .workflow_runs end
      | map(select(
          .path == ".github/workflows/app-image-candidate.yml"
          and .event == "merge_group"
          and .head_sha == $sha
          and (.head_branch | type == "string"
            and test("^gh-readonly-queue/staging/pr-[0-9]+-[0-9a-f]{40}$"))
          and .repository.full_name == $repo
          and .repository.id == $repo_id
          and .head_repository.full_name == $repo
          and .head_repository.id == $repo_id))
      | if any(.status == "completed" and .conclusion == "success") then "success"
        elif any(.status != "completed") then "pending"
        else empty end' || true
}

deadline=$((SECONDS + WAIT_SECONDS))
state=$(candidate_state)
while [ "$state" = pending ] && [ "$SECONDS" -lt "$deadline" ]; do
  sleep "$POLL_SECONDS"
  state=$(candidate_state)
done

if [ "$state" != success ]; then
  echo "No successful merge-queue app image for $GITHUB_SHA (${state:-none}); building it."
  decide false
  exit 0
fi

source_image="$REGISTRY/$CANDIDATE_REPO:$GITHUB_SHA"
target_image="$REGISTRY/$APP_REPO:$GITHUB_SHA"
# A re-run finds its earlier copy: the SHA tag is immutable, so copying again would fail.
if docker buildx imagetools inspect "$target_image" > /dev/null 2>&1; then
  echo "$APP_REPO already holds the image for $GITHUB_SHA."
else
  docker buildx imagetools create --tag "$target_image" "$source_image"
  echo "Copied the merge-queue app image for $GITHUB_SHA into $APP_REPO."
fi
decide true
