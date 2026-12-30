---
name: ship
description: Commit, push, and open a PR to staging in one shot — runs the cleanup pass and, when migrations changed, the db-migrate safety review first
argument-hint: "[optional context or scope notes]"
---

# Ship Command

Create the commit, push the current branch, and open a PR to staging in the user's voice. Don't ask the user to confirm the commit message or PR description first.

## Steps

1. **Check git status** to see what changed.
2. **Sync check**: `git fetch origin staging && git log --oneline origin/staging..HEAD`. The list must contain ONLY commits you can attribute to this session (recognizable subjects/SHAs); a worktree or branch cut from a stale local `staging` silently drags in unrelated commits.
   - If it shows commits you don't recognize, fix it now, **before** staging or committing new work:
     - If the working tree has uncommitted changes, stash them first so the rebase isn't blocked, and pin the entry by SHA. The stash list is shared across every worktree, so `stash@{0}` and `git stash pop` can grab another session's entry:
       ```bash
       git stash push -u -m ship-sync-fix && SHIP_STASH=$(git rev-parse 'stash@{0}')
       # once the branch is fixed (`git stash drop` rejects a raw SHA, so resolve the pinned
       # entry's current stash@{n} and drop only that; an empty lookup drops nothing):
       git stash apply "$SHIP_STASH" &&
         SHIP_STASH_REF=$(git stash list --format='%gd %H' | awk -v s="$SHIP_STASH" '$2==s{print $1}') &&
         { [ -z "$SHIP_STASH_REF" ] || git stash drop "$SHIP_STASH_REF"; }
       ```
     - Try `git rebase origin/staging` first.
     - **A rebase that finishes without conflicts does NOT mean the branch is clean**: it can replay stray commits onto the new base. After the rebase, re-run `git log --oneline origin/staging..HEAD` and re-check the list.
     - If the rebase conflicted on unrecognized commits, OR finished cleanly but the log still shows them, abandon it (`git rebase --abort` if mid-rebase) and rebuild, in this exact order:
       1. Still on `<original-branch>`, list `git log --oneline --reverse origin/staging..<original-branch>` and write down ONLY this session's SHA(s). The range also contains the stray commits, so cherry-picking the whole range recreates the polluted branch. Capture them now; after step 4 they are no longer in `HEAD`.
       2. `git checkout <original-branch>` (required if an interrupted attempt left you on `ship-sync-tmp`)
       3. `git branch -D ship-sync-tmp 2>/dev/null || true`
       4. `git checkout -b ship-sync-tmp origin/staging`
       5. `git cherry-pick` the captured SHAs, oldest-first. Resolve conflicts.
       6. `git branch -f <original-branch> HEAD && git checkout <original-branch> && git branch -D ship-sync-tmp`
   - Re-verify with `git log --oneline origin/staging..HEAD`: it must list only commits you recognize before you commit new work.
3. **Write the commit message** as `type(scope): description`, matching the repo's history:
   ```
   fix(scope): description for bug fixes
   feat(scope): description for new features
   improvement(scope): description for enhancements
   chore(scope): description for maintenance
   ```
   Scope is a short identifier (`undo-redo`, `api`, `ui`). Keep it concise. No "Co-Authored-By" lines.
4. **Run the cleanup and test gates.** Before the first push, do steps 1–2 of CLAUDE.md → "Before opening a PR" (`/simplify`, then the review rounds); a `/babysit` fix round needs only your own review.
   - If the diff modifies UI code (any non-test `.tsx` file, or anything under `apps/sim/components/`, `apps/sim/hooks/`, or `apps/sim/stores/`), run `/cleanup` unless it already ran on this diff. It runs the React/UI passes, the comment pass, and the test-audit pass, and applies fixes so they land in this commit.
   - Otherwise, if the diff adds or changes tests (`*.test.ts(x)`, `*.integration.ts`, `**/e2e/**`, `apps/sim/scripts/test-*-e2e.ts`), run `/test-audit audit <changed test files>`. Every new or changed test must pass the authoring gate; delete the ones that don't.
   - Then run the test files the diff adds or changes, plus the existing tests beside changed source files, with `bun run --cwd <workspace> test <paths>` (`bun run --cwd apps/sim test <paths>` for the app; `*.integration.ts` needs the setup in `.claude/rules/sim-testing.md`). A failing test aborts ship.
   - Then run root `bun run test`. It chains `test:scripts` (the `scripts/*.test.ts` suite CI runs) before every workspace suite, which workspace-scoped runs skip. A failing test aborts ship.
5. **Run migration safety**, only if the diff touches `packages/db/migrations/**` or `packages/db/schema.ts`:
   - Run `/db-migrate` to review the migration for zero-downtime safety.
   - `(cd packages/db && bunx drizzle-kit generate && git status --porcelain ./migrations)` must print nothing (CI's schema/migration sync step).
   - `bun run check:migrations origin/staging` must pass. Do not silence a flagged statement with a `-- migration-safe:` annotation unless `/db-migrate` confirmed the old code no longer depends on it; otherwise split the destructive change into a later deploy.
6. **Run pre-ship checks** from the repo root before staging: Phase A regenerates every committed artifact, Phase B runs the full audit suite CI's `lint` job enforces. Either phase failing aborts ship. Their runners (`scripts/generate-all.ts`, `scripts/run-audits.ts`) exit non-zero when any job fails; never replace them with a backgrounded loop and a bare `wait`, which swallows child exit codes.

   **Phase A: regenerate.** The umbrella generator runs every `generate:<x>` that has a matching `check:<x>`, plus `skills:sync` (see `scripts/generators.ts`), in dependency order; each is a no-op when in sync.
   ```bash
   # Non-zero means a generator FAILED: the summary names it. Keep the `exit 1` so a caller stops.
   bun run generate || { echo "❌ generator(s) failed — do not ship"; exit 1; }
   echo "✅ artifacts regenerated"
   ```
   Then `git status --short` to see what regenerated; stage those files in step 7 with your changes.

   **Do NOT blanket-run the domain generators.** `mship-tools:generate` reads the base catalog from the **external** Mothership worker checkout (`<copilot>/worker/packages/contracts/tool-catalog-v1.json`, the sibling `copilot` checkout; it fails with `ENOENT` where that is absent) and writes `apps/sim/lib/mothership/generated/tool-catalog-v1.ts` and `tool-schemas-v1.ts`. The other generated files there come from the worker's `contracts:sync`, never generated here. `generate:pi-model-catalog` (under `apps/sim`) regenerates from the installed Pi package, not repo source. `scripts/generate-docs.ts` rewrites the integration docs and client-safe catalog; run it when this PR changes their block or icon inputs or when `check:integration-catalog` reports drift, then review its broad diff. Regenerate a domain artifact only when **this PR's diff touches** its input, then run its matching check (e.g. `bun run mship-tools:check`) with the external source present.

   **Phase B: lint, then every audit CI enforces.** The env-flag audit is an inline workflow block, not a package script: when `apps/sim/lib/core/config/env-flags.ts` changed, run that workflow block verbatim. Run `bun run lint` first (it mutates files, so never in parallel with the audits):
   ```bash
   # lint autofixes and mutates; a non-zero lint must abort before the audits run.
   bun run lint || { echo "❌ lint failed — do not ship"; exit 1; }
   bun run apps/sim/scripts/check-block-registry.ts origin/staging || {
     echo "❌ block registry audit failed — do not ship"
     exit 1
   }
   # Runs every audit CI runs, concurrently; the list is derived in scripts/run-audits.ts.
   # Workflow lint (actionlint) runs only in CI's "Lint workflows" step.
   bun run check:audits || { echo "❌ audit(s) failed — do not ship"; exit 1; }
   bun run type-check || { echo "❌ type-check failed — do not ship"; exit 1; }
   # CI's `bun audit` step is continue-on-error (advisory), so it is not run here.
   ```
   Fix the cause of any failure (never silence it) and re-run. `check:migrations` is covered by step 5.
7. **Stage and commit** the changes with the message, including any files Phase A regenerated.
8. **Push to origin** on the current branch name. Use `--force-with-lease` if step 2 rewrote history (a clean rebase or a cherry-pick rebuild) on a branch that had already been pushed; a plain push is rejected in exactly the polluted-remote case step 2 fixes.
9. **Create the PR** to staging (see below), then do a final content check, not a count check:
   ```bash
   git fetch origin staging && git log --oneline --reverse origin/staging..HEAD
   gh pr view <n> --json commits -q '.commits[].messageHeadline'
   ```
   Re-fetch first; a stale local `origin/staging` can mask drift or flag a false mismatch. `--reverse` makes the log oldest-first, matching the PR list. The two lists must describe the same commits in the same order, the last being step 7's commit. If they don't match, redo step 2's fix and `git push --force-with-lease`.

## What to Omit

The repo is public. **Everything you publish (title, description, commit messages, every later comment) must stand on its own without the incident that produced it.** Never include:

- Customer, company, or user names; workspace/user/org/KB/connector IDs; email addresses
- Prod or staging operational data: log lines, DB rows, metrics, timestamps, incident details, canary/alert output
- Infrastructure specifics: hostnames (incl. tenant subdomains), ARNs, internal URLs, env var values, secret names
- Verbatim customer content: file names, document titles, sheet/column names, folder paths

Describe the bug by its mechanism, not by how you found it: "Expired OAuth credentials fail to refresh in the worker", not "the Sheets canary failed at 16:31Z for workspace abc-123". Aggregate counts are fine once detached from the tenant ("1,379 PDFs failed"). Replace real examples with placeholders (`<real sheet name>`) rather than cutting them.

**Keep measurements; drop absolute production scale.** Durations, ratios, before/after timings, and test and audit counts are the evidence a reviewer needs. Table and index byte sizes, row/chunk/document totals, dead-tuple counts, buffer and heap-fetch counts, and worker or instance counts size production or a tenant and do not belong. "Visiting four times as many tuples took 5.1s and 9.7s" is fine; "on a 132k-chunk index" or "reclaims ~19 GB" is not. Code and migration comments are published exactly like a PR body; they are the most commonly missed case.

**Scrub before publishing**: a leak is public the instant it posts, and editing does not unsend the notification email. This applies to every PR, including ones opened directly with `gh pr create`. Grep the title, body, `git log origin/staging..HEAD`, AND the diff:

```bash
# identities, IDs, infrastructure
grep -niE 'customer-or-company-name|@[a-z0-9.-]+\.(com|io|ai)|[0-9a-f]{8}-[0-9a-f]{4}-|\.sharepoint\.com|arn:aws|https?://[a-z0-9.-]*\.internal'
# absolute production scale — byte sizes, k/M-scale entity counts, 7-figure totals
grep -niE '[0-9][0-9.,]* ?(TB|GB)\b|[0-9]+(\.[0-9]+)?[kKmM][- ](row|chunk|document|vector|tuple|doc)|[0-9]{1,3}(,[0-9]{3}){2,}'
```

The second pattern allows ordinary engineering numbers (`5.1s`, `46 audits`, `2,921 tests`) and flags only production sizing.

## PR Description

Use this exact template in the user's voice: short, direct, active-voice bullets.

```markdown
## Summary
- bullet point describing what changed
- another bullet point if needed

Fixes SIM-<n>

## Type of Change
- [x] Bug fix (or appropriate type)

## Testing
Describe the checks, tests, and E2E artifacts run

## Checklist
- [x] Code follows project style guidelines
- [x] Self-reviewed my changes
- [ ] Tests added/updated and passing (new tests pass the `test-audit` authoring gate)
- [x] No new warnings introduced
- [x] I confirm that I have read and agree to the terms outlined in the [Contributor License Agreement (CLA)](./CONTRIBUTING.md#contributor-license-agreement-cla)
```

- Testing names what actually ran: the test files, lint, `check:audits`, `check:migrations` when migrations changed, and any E2E artifacts.
- Fill in checkboxes to match what was done.
- No screenshots section unless UI changed.

```bash
gh pr create --base staging --title "COMMIT_MESSAGE" --body "PR_BODY"
```
