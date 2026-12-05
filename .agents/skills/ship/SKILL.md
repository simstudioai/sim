---
name: ship
description: Commit, push, and open a PR to staging in one shot — runs the cleanup pass and, when migrations changed, the db-migrate safety review first
argument-hint: "[optional context or scope notes]"
---

# Ship

Don't ask the user to confirm the commit message or PR description before executing.

1. **Sync check**: `git fetch origin staging && git log --oneline origin/staging..HEAD`. Every listed commit must be one you can attribute to this session; a branch cut from a stale local `staging` silently drags in unrelated commits. If you see any you don't recognize, fix it before committing new work:
   - Commit WIP as a temp commit before rebasing and drop it after (never `git stash`: the stash list is shared across every worktree of the repo, so another session can pop your entry or you theirs).
   - Try `git rebase origin/staging`, then re-run the log: a rebase can replay stray commits onto the new base without any conflict.
   - If the rebase conflicts, `git rebase --abort` first. Then note your SHAs, `git checkout -B <branch> origin/staging && git cherry-pick <shas>`, re-check the log.
2. **Commit message**: `type(scope): description`. Types in use: `fix`, `feat`, `improvement`, `chore`, `docs`, `perf`, `refactor`, `test`, `ci`. Scope is a short identifier (`undo-redo`, `api`, `ui`).
3. **Cleanup and tests**
   - If the diff touches UI code (any non-test `.tsx`, or `apps/sim/components/`, `apps/sim/hooks/`, `apps/sim/stores/`), run `/cleanup` so its fixes land in this commit.
   - Otherwise, if it adds or changes tests, run `/test-audit audit <changed test files>`; delete tests that fail the authoring gate rather than shipping them.
   - Run the changed tests plus the tests beside changed source with `bun run --cwd <workspace> test <paths>`. A failure aborts ship.
4. **Migrations**: only if the diff touches `packages/db/migrations/**` or `packages/db/schema.ts`, run `/db-migrate`.
5. **Local gate**: run the commands in root `CLAUDE.md` → "Before calling a change done", each block as written and never wrapped in a backgrounded loop (a bare `wait` swallows exit codes). Also run `bun run check:sdk-names-frozen origin/staging`; `check:audits` skips it because it diffs against a base ref. Stage whatever `bun run generate` rewrote. Fix the cause of any failure; never silence it.
   - Domain generators outside `bun run generate` (`mship-tools:generate`, `generate:pi-model-catalog`, `scripts/generate-docs.ts`) read sources most worktrees lack; run one and its `:check` only when this diff touches its inputs.
6. **Commit and push.** Use `--force-with-lease` if step 1 rewrote history on an already-pushed branch.
7. **PR**: `gh pr create --base staging --title "<commit message>" --body "<body>"`, filling in `.github/PULL_REQUEST_TEMPLATE.md`. Then re-fetch and confirm `git log --oneline --reverse origin/staging..HEAD` and `gh pr view <n> --json commits -q '.commits[].messageHeadline'` list the same commits in the same order; if not, redo step 1 and force-push.

## Voice

- Short, direct bullets, active voice, no fluff.
- Testing names what actually ran: test files, lint, `check:audits`, `check:migrations` when migrations changed, E2E artifacts.
- Drop template sections that don't apply; no screenshots section unless UI changed.
- No `Co-Authored-By` lines in commits.

## What to omit

The repo is public. Everything you publish (title, body, commit messages, code and migration comments, later PR comments) must stand on its own without the incident that produced it. Never include:

- Customer, company, or user names; workspace/user/org/KB/connector IDs; email addresses
- Prod or staging operational data: log lines, DB rows, metrics, timestamps, incident details, canary/alert output
- Infrastructure specifics: hostnames (incl. tenant subdomains), ARNs, internal URLs, env var values, secret names
- Verbatim customer content: file names, document titles, sheet/column names, folder paths

Describe the bug by its mechanism, not how you found it: "Expired OAuth credentials fail to refresh in the worker", not "the Sheets canary failed at 16:31Z for workspace abc-123". Replace real examples with placeholders (`<real sheet name>`) rather than cutting them.

Keep timings, ratios, and test counts; drop anything sizing prod or a tenant (byte sizes, row/doc totals, instance counts). Code and migration comments are the most commonly missed case.

Scrub before publishing, not after: a leak is public the instant it posts. Grep the title, body, `git log origin/staging..HEAD`, and the diff:

```bash
grep -niE 'customer-or-company-name|@[a-z0-9.-]+\.(com|io|ai)|[0-9a-f]{8}-[0-9a-f]{4}-|\.sharepoint\.com|arn:aws|https?://[a-z0-9.-]*\.internal'
grep -niE '[0-9][0-9.,]* ?(TB|GB)\b|[0-9]+(\.[0-9]+)?[kKmM][- ](row|chunk|document|vector|tuple|doc)|[0-9]{1,3}(,[0-9]{3}){2,}'
```
