---
name: babysit
description: Drive a PR to a clean review (Greptile 5/5, zero open threads, all checks green) — ships if needed, keeps it mergeable against staging, fixes real findings, replies to and resolves every thread, and loops until clean
---

# Babysit a PR

Needs a PR number; with none and no open PR for the branch, run `/ship` first. Run under `/loop` so it survives wakeups; pace each wait with `ScheduleWakeup` (~300s fallback), never a sleep loop.

## Reviewers

Greptile (`greptile-apps`) and cubic (`cubic-dev-ai`) both review on PR open and on every push, and both post inline threads that count toward clean.

- Greptile's verdict is a `Confidence Score: X/5` line in its latest summary comment, edited in place across rounds. cubic has no score, only threads, and often lands its first threads a round after Greptile.
- cubic reviews the commit that was HEAD when its run started. Check the current HEAD before treating its finding as real: a stale finding is a reply-and-resolve, not a fix.
- After a push, both checks (`Greptile Review`, `cubic · AI code reviewer`) should go `pending`. Re-trigger only one that didn't, as its own comment: `@greptile`, or `@cubic-dev-ai review this PR` (`@cubic` alone does nothing).

## Clean

All four, checked fresh after every push (an open thread from an earlier round still counts):

1. `gh pr view <n> --json mergeable` is not `CONFLICTING` (a conflicting PR gets no new CI, so green checks can be stale).
2. Greptile's latest summary reports 5/5.
3. No `reviewThreads` with `isResolved: false` from either bot, across every page (`first: 50` is one page; follow `pageInfo.hasNextPage`). A `ReviewThread` has no author field; read `comments.nodes[0].author.login`.
4. `gh pr checks <n>` shows nothing `fail` and nothing `pending`. A pending check has not reported, so it is not clean yet.

## Each round

- **Conflict** (`gh pr view <n> --json mergeable` is `CONFLICTING`): `git fetch origin staging && git rebase origin/staging`, never a merge commit.
- **Failing check**: treat it as a finding.
- **Triage every open thread on its merits:**
  - Real bug: fix the cause, matching the pattern a sibling in the codebase already uses for the same problem (grep for it first). Never a workaround, broad try/catch, or suppression.
  - False positive: change nothing; reply with the specific reason (the type, the established pattern, the doc).
  - Already fixed by another finding this round: say so and resolve.
- **Reply to every thread, then resolve it.** Never resolve silently, never drop a finding.
  ```bash
  gh api repos/<owner>/<repo>/pulls/<n>/comments/<databaseId>/replies -f body="<what was done and why>"
  gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "<threadId>"}) { thread { isResolved } } }'
  ```
- **Before every push**, run `/ship` steps 1 and 3–5 on the round's diff (sync check, cleanup and tests, migrations, local gate): long loops are where branches drift. Push the round as one commit (`--force-with-lease` after any rebase), then run `/ship` step 7's commit-list comparison.

Replies are public and the bots quote them back. `/ship` → "What to omit" applies to every reply; run its grep before posting evidence gathered from prod.

## Stop

- Clean.
- The same unresolved finding or conflict survives two rounds with no new information: surface it to the user.
- The user interrupts.

Report: rounds taken, each fix in one line, each pushback and why, and the final Greptile score, open-thread count, and check status.
