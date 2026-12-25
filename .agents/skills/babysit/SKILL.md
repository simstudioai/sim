---
name: babysit
description: Drive a PR to a clean review (Greptile 5/5, zero open threads, all checks green) — ships if needed, keeps it mergeable against staging, fixes real findings, replies to and resolves every thread, and re-triggers Greptile and cubic only when there is something new to review. Use after `/ship`, or when asked to babysit a PR or work its reviews until clean.
---

# Babysit PRs

Own a PR through review: wait for the automatic review round, then drive fix → reply → resolve → re-review cycles until it is clean, keeping the branch mergeable against staging. Run it under `/loop` with no fixed interval so it self-paces on review latency and survives across wakeups.

## Inputs

A PR number. If none is given and the current branch has no open PR, run `/ship` first (it includes the `origin/staging` sync check; see `.agents/skills/ship/SKILL.md`).

## Two reviewers

Both post inline threads that count toward "clean", and each is re-triggered separately:

| | Greptile (`greptile-apps`) | cubic (`cubic-dev-ai`) |
|---|---|---|
| Verdict | `Confidence Score: X/5` in a summary comment | no score — only inline threads |
| Summary comment | edited in place across rounds | fresh review per run |
| Re-trigger | `@greptile` | `@cubic-dev-ai review this PR` (`@cubic` alone does not trigger it) |
| Latency | 1–3 min | 1–3 min |

Every review run costs money, so re-trigger only when there is something new to judge:

- **Re-trigger** after a push that changes behavior the last review has not seen: a real bug fix, new logic, or a conflict resolved by rewriting code.
- **Don't** for comments, naming, formatting, test tidying, behavior-preserving cleanup, generated files, lockfiles, a clean rebase, or a push with no changes. The last verdict stands.
- **Batch first.** Collect both bots' findings, CI failures and your own cleanups, then push and re-trigger once, never once per fix.

When a round warrants it, post **both**, as two separate comments; triggering only Greptile leaves cubic's findings unchecked against the fix.

cubic reviews the commit that was HEAD when its run started, so a thread can describe code a later commit already changed. Check whether current HEAD still has the problem before treating a cubic finding as real; a stale finding is a reply-and-resolve, not a fix.

## Definition of "clean"

All three must hold:

1. The latest Greptile summary comment reports **Confidence Score: 5/5**. It may predate pushes that did not warrant a re-trigger.
2. `reviewThreads` (GraphQL, see below) has **zero threads with `isResolved: false`**, from either bot.
3. Every check has **finished and passed**: `gh pr checks <n>` shows no `fail` *and* no `pending`. A `pending` check has not reported yet; wait for it (step 10 covers a check that never settles).

"No new comments this round" is not clean: a thread can be open from an earlier round, and cubic often lands its first threads a round after Greptile's. Check all three freshly after every push.

## Loop

1. **Check current state**, including whether the PR is still mergeable:
   ```bash
   gh pr view <n> --json mergeable
   gh pr checks <n> | grep -v skipping
   gh pr view <n> --json comments -q '[.comments[] | select(.author.login=="greptile-apps")] | last | .body'
   gh api graphql -f query='
   query { repository(owner: "<owner>", name: "<repo>") { pullRequest(number: <n>) {
     reviewThreads(first: 50) { pageInfo { hasNextPage endCursor } nodes { id isResolved path line
       comments(first: 5) { nodes { id databaseId author { login } body } } } } } } }'
   ```
   The score is a line inside the body of Greptile's *latest* comment, which it edits in place.
   `reviewThreads(first: 50)` is one page: while `pageInfo.hasNextPage` is `true`, re-run the query with `after: "<endCursor>"` before evaluating "clean".
   A `ReviewThread` has no author field (adding one makes the query fail); read the opener's identity at `comments.nodes[0].author.login`.
   If `mergeable` is `CONFLICTING`, fix that first (step 2). Treat a failing check exactly like a review finding. If a check is still `pending`, do not evaluate "clean": go to step 9 and wait. Otherwise, if all three clean conditions hold across all pages, stop and report (see "Reporting").

2. **If the PR has a merge conflict**, rebase rather than merge (step 6's rebase would discard a merge commit): `git fetch origin staging && git rebase origin/staging`, resolve each conflict and `git rebase --continue` until it finishes. Then run step 6 (the sync check and the `/ship` gates), then steps 7–8: push with `--force-with-lease`, and re-trigger review only if the resolution warrants it.

3. **If no review has run yet** (fresh PR, no bot comments): both run automatically on PR open. Confirm via `gh pr checks <n>` (look for `Greptile Review` and `cubic · AI code reviewer`) and wait for both; they finish at different times.

4. **If a review round has landed and it isn't clean**, triage every `isResolved: false` thread on its own merits:
   - **Real bug**: fix the actual cause, matching how the codebase already solves that kind of problem (e.g. an SSRF-prone user-supplied-host fetch uses the existing `validateUrlWithDNS`/`secureFetchWithPinnedIP` pattern; grep for a sibling solving the same problem first). Never patch around a finding with a workaround, a broad try/catch, or a suppression comment.
   - **False positive**: don't change code. Reply with the specific reason it doesn't apply (cite the type definition, the established pattern, or the doc it follows).
   - **Already fixed by an earlier finding in the same round**: say so and resolve without a duplicate change.

5. **Reply to every thread individually** before resolving it; never resolve silently:
   ```bash
   gh api repos/<owner>/<repo>/pulls/<n>/comments/<databaseId>/replies -f body="<what was done and why>"
   ```
   Then resolve via GraphQL (needs the thread `id` from step 1, not the comment id):
   ```bash
   gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "<threadId>"}) { thread { isResolved } } }'
   ```

6. **Before pushing, re-run the full sync check from `/ship` step 2**: the whole check-and-recover flow (stash WIP pinned by SHA as `/ship` step 2 shows, rebase, verify the rebase didn't cleanly replay stray commits, cherry-pick rebuild if it did or if it conflicted), not just the log command. A long babysit session is exactly when a branch drifts. Then run `/ship` steps 4–6 on this round's diff: the cleanup and test gates, migration safety, and the regenerate + audit phases.

7. **Commit and push** the round's fixes as one commit. Use `--force-with-lease` whenever step 6 rewrote history (a clean rebase counts, not only the cherry-pick rebuild). After every push, run `/ship` step 9's check that the PR's commit list matches the branch:
   ```bash
   git fetch origin staging && git log --oneline --reverse origin/staging..HEAD
   gh pr view <n> --json commits -q '.commits[].messageHeadline'
   ```

8. **Re-trigger both reviewers only if this push warrants it** (see "Two reviewers"); otherwise go to step 9 and wait for CI alone. Post each as its own PR comment; a combined comment does not reliably trigger both:
   ```bash
   gh pr comment <n> --body "@greptile"
   gh pr comment <n> --body "@cubic-dev-ai review this PR"
   ```
   Then confirm both picked it up: `gh pr checks <n>` should show `Greptile Review` and `cubic · AI code reviewer` as `pending`. If one stayed `pass` from the previous round, its trigger did not land; re-post that one.

9. **Wait for the new round**, then go back to step 1. Both bots report as checks, so one command
   waits for CI and both reviews and returns the moment the last one finishes. Start it only once
   `gh pr checks <n>` lists this push's checks (and both bots as `pending` if you re-triggered
   them); with no checks registered yet it can return at once:
   ```bash
   gh pr checks <n> --watch --interval 20 >/dev/null 2>&1; gh pr checks <n> | grep -v skipping
   ```
   Run it in the background (Claude Code: `run_in_background`, which wakes you when it exits) so
   no round waits on a timer. Under `/loop`, also schedule a long fallback wakeup (~1800s) with
   the same `/loop babysit PR <n>` prompt in case the command hangs. Never busy-poll in a sleep
   loop.

10. **Stop conditions**: clean state reached, or the same unresolved finding, merge conflict or still-`pending` check survives two consecutive rounds with no new information (surface it to the user instead of looping), or the user interrupts.

## Reporting

When the loop ends, summarize: how many rounds it took, what was fixed (one line each), what was pushed back on as a false positive and why, and the final state: Greptile score, open thread count across both bots, and whether every check finished and passed.

## Public-repo hygiene

Every reply, comment and commit you post is public and permanent, and review bots quote your replies back. `/ship`'s "What to Omit" (the category list and the pre-publish grep) applies to every post in this loop. Triaging a finding often means pasting evidence gathered from prod, which is exactly when it gets violated: run the grep on the reply before posting, since editing a comment does not unsend its notification email.
