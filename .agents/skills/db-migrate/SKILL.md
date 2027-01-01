---
name: db-migrate
description: Author or review a Drizzle DB migration for zero-downtime safety — expand/contract phasing, backward-compatibility with the deployed app version, and writing the `-- migration-safe` acknowledgment the check:migrations lint requires. Use when adding/editing files under `packages/db/migrations/` or changing `packages/db/schema.ts`.
---

# DB Migrate Skill

You make schema changes that survive a deploy without downtime. The `check:migrations` lint (`scripts/check-migrations-safety.ts`) is the deterministic gate; you are the judgment that decides whether a flagged change is actually safe and writes the annotation that satisfies it.

## The window (why this matters)

A deploy runs the migration, then rolls out the new app image via blue/green. The two are **not atomic and cannot be** — during cutover the old task set keeps serving against the **already-migrated** schema. So:

> Every migration must be backward-compatible with the app version that is *already deployed*.

If a migration drops a column the old code still reads, renames one, or adds a `NOT NULL` the old inserts don't populate, the old code throws until traffic fully shifts — the downtime we're guarding against. You can't fix this by reordering the pipeline; the only fix is discipline.

## Expand / contract

Split every breaking change across **two deploys**:

1. **Expand** (this PR): additive, backward-compatible schema + code that tolerates *both* the old and new shape.
2. **Contract** (a later PR, after expand is fully deployed): remove the old thing, now that nothing reads it.

Never put expand and contract in the same PR. If this PR both removes the code that used a column *and* drops the column, the old code is still live during cutover — split it.

### Per-operation playbook

| You want to | Do (deploy 1 = expand) | Do (deploy 2 = contract) |
|---|---|---|
| Add a required column | `ADD COLUMN` nullable or `DEFAULT`; code writes it | backfill, then `SET NOT NULL` |
| Rename a column/table | add the new name; code dual-writes / reads new-then-old | drop the old name |
| Drop a column/table | stop all reads/writes in code; ship it | `DROP` (annotate) |
| Change a column type | add a new column of the new type; dual-write | backfill, swap reads, drop old |
| Add FK / CHECK | `ADD CONSTRAINT ... NOT VALID`, then `VALIDATE CONSTRAINT` after a `COMMIT;` breakpoint (same migration, as `0548` does, or a later one). Until validated, it holds for new writes only: rows from before it are never checked (`constraint-never-validated`) | — |
| Change an FK's `ON DELETE` | after `COMMIT;`, one `DO` block guarded on `pg_constraint.confdeltype` that drops the key and re-adds it **under the same name** `NOT VALID` (code may match the name, e.g. a `23503` handler); then `SET lock_timeout = 0` → `VALIDATE CONSTRAINT` (see `0557`) | — |
| Add UNIQUE / PRIMARY KEY to an existing table | `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS` (index pattern below), then `ADD CONSTRAINT ... UNIQUE USING INDEX` (or `PRIMARY KEY USING INDEX`) | — |
| Add a column filled per row (`gen_random_uuid()` default, serial, identity) | add it nullable or with a constant default; `SET DEFAULT` for new rows separately; batched backfill | `SET NOT NULL` |
| Add a stored generated column | none without a rewrite: PostgreSQL computes it for every row. Add a plain column the app (or a trigger) fills, and backfill in batches | — |
| Add an enum value and use it | `ALTER TYPE ... ADD VALUE IF NOT EXISTS`, then a `COMMIT;` before anything uses the value: PostgreSQL refuses it until the `ADD VALUE` commits, and a release's migrations share one transaction | — |
| Index an existing table | `COMMIT;` breakpoint → `SET lock_timeout = 0` → `CREATE INDEX CONCURRENTLY IF NOT EXISTS` → `SET lock_timeout = '5s'` (see `packages/db/scripts/migrate.ts`) | — |
| Drop an index | `COMMIT;` breakpoint → `DROP INDEX CONCURRENTLY IF EXISTS` — plain `DROP INDEX` takes ACCESS EXCLUSIVE on the table | — |
| Backfill data | batched + idempotent `UPDATE` (keyset/`WHERE`, bounded) | — |
| Anything in a migration with a `COMMIT;`, or in a later one released with it | write every statement to run twice: `IF NOT EXISTS` / `IF EXISTS`, `OR REPLACE`, `ADD VALUE IF NOT EXISTS`, and `ADD CONSTRAINT` or `CREATE TYPE` inside a `DO` block that checks the catalog first (see `0540` and `0541`) | — |

A foreign key to `user` never cascades into billing history (`usage_log.user_id` is `SET NULL`). A new workspace-shared table keyed by its creator gets a handoff in `apps/sim/lib/workspaces/resource-handoff.ts`, which departure and `deleteUserAccount` run, rather than a cascade; check that file for which tables it covers (workspace API keys, for one, are not handed off, and `/admin/remove-user` skips the handoff entirely). Before choosing `SET NULL`, the column itself must be nullable (drop `NOT NULL` in the same swap), and check the table's CHECKs for `<column> IS NOT NULL` and the readers that filter on it: either makes a nulled row fail the delete or vanish.

A `CREATE INDEX`, `ADD COLUMN`, or `ADD CONSTRAINT` against a table **created in the same migration** is always safe (no rows, no live traffic) — the lint already suppresses those. Replay safety is the exception: drizzle journals a migration only after its last statement, so once a `COMMIT;` has ended its transaction a failed run replays the whole file, and every later one, from the top (`not-replay-safe`).

## The history is append-only

drizzle trusts `packages/db/migrations/meta/_journal.json` without checking, and `check:migrations` guards it:

- **`when` must be above every earlier entry's.** drizzle applies a migration only when its `when` is above the newest one the database already ran, and never says it skipped one. A migration renumbered after another merged keeps its older generation time, so raise its `when` by hand above the last entry on `origin/staging`, or every existing database skips it while fresh ones (CI included) run it (`journal-when-order`).
- **Never edit or delete a migration the base already journals**, nor its journal entry. Databases that ran it never see the edit, and drizzle does not compare hashes, so fresh installs silently diverge from them. Make the change in a new migration (`applied-migration-edited`, `journal-history-changed`).

## Tracking the contract (don't let it rot)

The contract half is deferred to a later deploy — and that is exactly when it gets forgotten, leaving dead columns, orphaned tables, and `NOT NULL`s that never land. Every deferred contract must become a durable, greppable TODO.

When an expand defers a drop, leave a **`contract-pending`** marker on the legacy column/table in `packages/db/schema.ts` — that is the file you will be editing when you finally do the drop, so the reminder lives where the work happens:

```ts
// contract-pending(after #5035 is fully deployed): drop once permission-check.ts stops reading it
workspaceId: text('workspace_id'),
```

Format: `contract-pending(<precondition>): <what to drop> — <why it's safe once the precondition holds>`. The precondition names the PR/release that removes the last reader and **must be fully deployed** before the contract ships.

- **The TODO list is a grep** — always accurate, never drifts: `grep -rn "contract-pending" packages/db apps/sim`. Run it when starting migration work to see what is owed.
- While a drop is pending, tag each doomed column `@deprecated` and make every read of that table name its columns: no argless `select().from(t)`, `findFirst()` without `columns`, argless `.returning()`, or bare `getTableColumns(t)` — use `omit(getTableColumns(t), [...])`. `check:pending-drop-tables` enforces this.
- For anything with a real owner or schedule, also open a tracking issue and put its number in the marker.
- **Close the loop in the contract PR:** the contract migration's `-- migration-safe:` annotation references the expand, and you **delete the `contract-pending` marker** in the same PR:
  ```sql
  -- migration-safe: contract of #5035 — workspace_id readers removed there, deployed 2026-06-10
  ALTER TABLE "permission_group" DROP COLUMN "workspace_id";
  ```
- An expand merged **without** a marker for the drop it defers, or a contract merged **without** removing its marker, is a bug — flag it in review.

## The judgment the lint can't do

The lint flags risky *shapes*; it cannot know whether a given drop is *safe right now*. For each flagged statement, do the work it can't:

1. **Is the dependency gone?** Grep the app for the table/column: search `apps/sim` and `packages` for the column name, the Drizzle field (camelCase), and the table object. If any live read/write remains, it is **not** safe — fix the code first.
2. **Did the expand already ship?** The removal of that read/write must be in a deploy that is *already out*, not this same PR. If it's in this PR, split: land the code change now, do the destructive migration in a follow-up after it deploys.
3. **Backfills:** confirm the `UPDATE`/`DELETE` is batched (bounded `WHERE`/keyset, not a single whole-table statement), idempotent (safe to replay — a failed migration re-runs unjournaled files from the top), and safe under concurrent writes from the still-live old app.

## Workflow

1. Edit `packages/db/schema.ts`, then `cd packages/db && bunx drizzle-kit generate` to produce the SQL. If this is an expand that defers a drop, leave a `contract-pending` marker on the legacy column (see "Tracking the contract"). If this is the contract, delete the marker it resolves.
2. Hand-edit the generated SQL where the playbook requires it: `CONCURRENTLY` + `COMMIT;` breakpoint for indexes on existing tables, `NOT VALID` for constraints, batching for backfills.
3. Run `bun run check:migrations` (base defaults to `origin/staging`).
   - **Hard errors** (`add-not-null-no-default`, `rename`, `index-not-concurrent`, `concurrent-index-not-idempotent`, `concurrent-index-no-commit`, `drop-index-not-concurrent`, `concurrent-drop-index-not-idempotent`, `concurrent-drop-index-no-commit`, `constraint-not-valid`, `constraint-builds-index`, `add-column-rewrites-table`, `not-replay-safe`, the journal and history rules, …): rewrite into expand/contract. Do **not** try to annotate them away — the lint won't accept it.
   - **Annotate tier** (`drop-table`, `drop-column`, `drop-constraint`, `drop-default`, `set-not-null`, `alter-type`; `constraint-never-validated` when existing rows must be repaired before a later VALIDATE, with a reason that says what validates it; `enum-value-used-before-commit` only when the literal never reaches that enum): only after you've confirmed steps 1–3 above, add a comment on the line directly above the statement:
     ```sql
     -- migration-safe: `secret` read removed in v0.6.1 (#1234), shipped two deploys ago
     ALTER TABLE "webhook" DROP COLUMN "secret";
     ```
     The reason must be specific and name the PR/version that removed the dependency. An empty reason fails the lint.
   - **Warnings** (`data-backfill`): non-blocking, but confirm the batching/idempotency before merging.
4. Regenerate the test schema mock: `bun run generate:schema-mock` (`check:schema-mock` in `check:audits` fails after any `schema.ts` change until you do).
5. Re-run `(cd packages/db && bunx drizzle-kit generate)` once your migration is written: it must report no schema changes and write no new file, or CI fails on the schema and migrations disagreeing.
6. Verify locally: `cd packages/db && bun run db:migrate` against a dev DB.

## Hard rule

Never annotate a destructive statement just to make the lint pass. The annotation is a claim that you verified the old code no longer depends on it. If you can't make that claim truthfully, the change belongs in a later deploy — tell the user to split it.
