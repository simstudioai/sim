---
name: add-column-type
description: Add a new table column type to Sim — registry entry, icon, storage shape, coercion, and the behavioral hooks the grid and API read. Use when adding a value kind under `apps/sim/lib/table/column-types/`.
argument-hint: <type-name>
---

# Adding a Table Column Type

A column type is a value rule in `@sim/table-cells/rules` plus one definition file in `apps/sim/lib/table/column-types/`. **If you find yourself adding `case 'yourtype':` or `=== 'yourtype'` outside `column-types/`, the registry is missing a field: add the field.** A missed per-type branch fails silently (a wrong `jsonbCast` breaks every filter on the column). The documented exceptions are `coerceValue` in `lib/table/import.ts` (step 6) and the workflow SDK's `valueType()` (step 7), which can't read the app registry.

## Let the compiler drive

Append the id to `CELL_TYPES` in `packages/table-cells/src/rules.ts` (picker order; `COLUMN_TYPES` re-exports it) and run type-check. You should get exactly: the `CELL_RULES` entry, `COLUMN_TYPE_REGISTRY` (`registry.ts`) and `COLUMN_TYPE_SERVER_REGISTRY` (`registry.server.ts`). If the type owns metadata, adding its key to `TYPE_SPECIFIC_COLUMN_KEYS` adds `FOREIGN_METADATA_VERB` and `ColumnDefinition`. Any other error is a site reading a hardcoded type list: make it read the registry.

## Steps

1. **Storage shape.** What a cell literally holds in `user_table_rows.data` decides `jsonbCast`: `'numeric'` for numbers, `'timestamptz'` for ISO strings, `null` for text-comparable values. **Prefer an existing primitive over a new shape**: `currency` stores a plain number and keeps its ISO code as display metadata, so filtering, sorting, uniqueness and CSV export reuse the numeric paths, and re-denominating rewrites zero rows.
2. **Value rule** in `CELL_RULES` (`packages/table-cells/src/rules.ts`): `coerce` is shared by the server write, the grid's optimistic cache and the CLI's offline row check, so it must accept every shape a value legitimately arrives in (paste, CSV, tool write); refusing nulls the cell. Read the `CellRule` TSDoc for `salvage` and `valueForEquality`.
3. **Definition** `column-types/{id}.ts` exporting `{id}ColumnType`: copy the closest type (`currency.ts` spreads `CELL_RULES.currency`). Read the `types.ts` TSDoc before overriding optional hooks. `isCompatibleWith` gates conversion and must read the value exactly as `coerce` will, or a conversion passes its check and then nulls the cell.
4. **Icon** `packages/emcn/src/icons/type-{kebab}.tsx`: copy a `type-*` sibling and keep its viewBox and optical center (a few tenths off is visible at 14px). Export `Type{Pascal}` alphabetically from `packages/emcn/src/icons/index.ts`.
5. **Migrations** (`migrateCellsTo` / `migrateCellsFrom` in `registry.server.ts`) when converting to or from the type changes stored bytes. Load-bearing: filters apply `jsonbCast` to whatever is stored, so a non-castable leftover makes every query on the column fail. Prefer set-based SQL; when the transform needs JS (`currency`'s separator disambiguation), compute values during the compatibility scan, pass them through `resolved`, and apply them in one batched statement.
6. **Import path**: add the `coerceValue` arm in `lib/table/import.ts`. It is deliberately separate from `coerce`: an import keeps an unparseable value as its raw string so the row error can name it. Don't extend `inferColumnType` (CSV inference) unless asked: inference cannot supply configuration (an option set, a currency code).
7. **Workflow SDK**: add the `column.<type>()` helper to `packages/workflow-sdk/src/workspace/table.d.ts`, map its row value in `valueType()` (`packages/workflow-sdk/src/codegen/workspace.ts`, defaults to `string`), and run `bun run generate`.
8. **Docs** row in `apps/docs/content/docs/tables/index.mdx`.

## Metadata keys are not compiler-enforced

A type-owned key (like `currencyCode`) must also be added in each of these, none of which fails to compile if forgotten:

| Where | If you forget |
|---|---|
| `TYPE_SPECIFIC_COLUMN_KEYS` | never stripped on conversion; poisons the target type |
| `lib/api/contracts/tables.ts` (all three column schemas + `refineColumnOptions`) | zod strips it; silently never saved |
| `lib/api/contracts/v2/tables.ts`, `lib/table/application/columns.ts` | the v2 API drops it |
| `addTableColumn` param type (`lib/table/columns/service.ts`) | callers cannot pass it |
| a metadata-only update (model: `updateColumnCurrency`) + a branch in `performUpdateTableColumn` (`lib/table/orchestration/columns.ts`) | changing it is a silent 200 no-op |
| `column-config-sidebar.tsx` | no UI to set it |
| `table-grid.tsx` delete-column undo + `use-table-undo.ts` | undo resets it |

## Traps

- **Import cycle**: `column-types/select.ts` imports `lib/table/select-values.ts`, so `select-values.ts` must not import the registry (fails at module init).
- **Client-safe registry**: `registry.ts` and its imports stay free of `@sim/db`, `drizzle-orm` and `next/server`, because the grid imports it directly. Only `registry.server.ts` touches drizzle.
- **Don't re-export the registry from `@/lib/table`**: dozens of server modules import that barrel, and it would pull `@sim/emcn/icons` into all of them. Deep-import `@/lib/table/column-types`.

## Validate

- Grep for leaks: `grep -rnE "(===|!==) '{id}'|case '{id}':" apps/sim --include='*.ts' --include='*.tsx' | grep -v column-types/`. A hit that mounts a specific component or encodes a one-off behavior is fine; one that restates what the registry could answer (icon, label, operator set, cast, coercion) is a leak.
- `bun run --cwd apps/sim test lib/table 'app/workspace/[workspaceId]/tables' lib/api app/api/table app/api/v1`: existing tests pass **unchanged**; editing one means you changed another type's behavior.
- In the running app, on a table with one column of every type: create, edit (inline, popover, row modal), paste from a spreadsheet, filter, sort, convert to and from other types, export CSV, undo a column delete.
