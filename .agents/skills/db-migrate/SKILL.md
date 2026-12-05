---
name: db-migrate
description: Author or review a Drizzle DB migration for zero-downtime safety — expand/contract phasing, backward-compatibility with the deployed app version, and writing the `-- migration-safe` acknowledgment the check:migrations lint requires. Use when adding/editing files under `packages/db/migrations/` or changing `packages/db/schema.ts`.
---

# DB Migrate

`check:migrations` flags risky shapes deterministically; you supply the judgment it can't: whether a flagged change is safe *right now*, and the annotation that says so. Every migration must stay backward-compatible with the app version already deployed, because the old task set keeps serving against the migrated schema during blue/green cutover.

## Expand / contract

Split every breaking change across **two deploys**: an additive **expand** with code tolerating both shapes, then, after it is fully deployed, a **contract** removing the old thing. Never both in one PR: if this PR removes the code reading a column *and* drops it, the old code is still live during cutover. Backfills are batched (bounded `WHERE`/keyset) and idempotent (a failed migration re-runs unjournaled files from the top), and safe under concurrent writes from the still-live old app.

## Track the deferred contract

The contract is deferred, which is exactly when it gets forgotten (dead columns, orphaned tables, `NOT NULL`s that never land). An expand that defers a drop leaves a marker on the legacy column/table in `packages/db/schema.ts`, where the drop will happen:

```ts
// contract-pending(after #5035 is fully deployed): drop once permission-check.ts stops reading it
```

- `grep -rn "contract-pending" packages/db apps/sim` is the owed-work list; run it when starting migration work.
- Mark each doomed column `@deprecated`. Anything with a real owner or schedule also gets a tracking issue, numbered in the marker.
- The contract PR's `-- migration-safe:` reason references the expand, and the PR deletes the marker. An expand without its marker, or a contract that leaves it, is a review finding.

## Before annotating a flagged statement

1. **Is the dependency gone?** Grep `apps/sim` and `packages` for the column name, the camelCase Drizzle field, and the table object. Any live read/write means not safe: fix the code first.
2. **Did the removal already ship?** It must be in a deploy that is already out, not this PR. If it's in this PR, split.
3. **Backfills** meet the bar above.

The `-- migration-safe: <reason>` comment goes on the line above the statement and names the PR/version that removed the dependency. It is a claim you verified the old code no longer depends on it: never annotate just to pass the lint. If you can't make the claim truthfully, tell the user to split the change.

## Workflow

1. Edit `schema.ts`, run `cd packages/db && bunx drizzle-kit generate`, then hand-edit the SQL where the lint requires (`CONCURRENTLY` with a `COMMIT;` breakpoint for indexes on existing tables, `NOT VALID` constraints, batched backfills). Operations on a table created in the same migration are safe.
2. `bun run check:migrations`; rewrite hard errors into expand/contract rather than annotating.
3. `bun run generate:schema-mock`, and re-run `cd packages/db && bunx drizzle-kit generate`: it must produce no new file.
4. `cd packages/db && bun run db:migrate` against a dev DB.
