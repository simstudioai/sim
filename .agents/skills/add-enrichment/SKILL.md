---
name: add-enrichment
description: Add a code-defined table enrichment (registry entry) under `apps/sim/enrichments/` backed by an ordered provider cascade, ensuring every provider tool it calls has hosted-key support. Use when adding a per-row table enrichment that fills cells via existing Sim tools.
argument-hint: <enrichment-name>
---

# Adding a Table Enrichment

An enrichment (`apps/sim/enrichments/{id}/`) runs per table row: an ordered cascade of providers, each calling one existing tool through `executeTool`, which injects a BYOK or hosted key and bills. Copy `enrichments/work-email/` and register it in `enrichments/registry.ts` (catalog order is registration order). Read `enrichments/types.ts` and `providers.ts` (`toolProvider`, `splitName`, `normalizeDomain`, `str`); never edit `run.ts`.

## Providers

- **Check the real tool shape.** Read each tool's `params` and `outputs`/`transformResponse` to confirm it accepts what table columns can supply and exposes the field you need.
- **Order by accuracy first, then price per hit.** Order decides which answer wins when providers disagree, so never move a more accurate provider behind a cheaper one without benchmark evidence. Among similarly accurate ones, put free-on-miss and cheaper providers before those that bill on a miss or charge more per hit (check vendor billing docs and `hosting.pricing`).
- **Verified hits.** Prefer a vendor's verified-only option (Prospeo `only_verified_email`) when it turns an unverified result into a free miss. Otherwise a provider that can return an unconfirmed hit (catch-all guess, `risky` status) declares `isVerified(output)`: the hit is held while later providers look for a confirmed one. `isVerified: false` marks a provider that never confirms (a database record); it runs only while nothing is held.
- **Never Apollo or LinkedIn APIs.** Their terms forbid hosted use, so they are never providers.
- **Hosted keys.** Every provider tool needs a `hosting` block; if one lacks it, run `/add-hosted-key` first (without it the cell stays blank on hosted Sim unless the workspace brings a key). The deployment also needs the tool's `{PREFIX}_COUNT` / `{PREFIX}_1..N` env set.

## Definition

- Keep the file client-safe (no `@/tools` import): the catalog ships to the browser and the runner does the tool call.
- `buildParams` returns `null` when inputs are insufficient (provider skipped); `mapOutput` returns `null` on a miss (falls through). Coerce numbers explicitly; never pass `''` to a number output.
- Person enrichments take one canonical `fullName` and split it for tools that need first/last.
- Output ids are the keys `mapOutput` returns; output names are the default column names.

## Verify

In a table, **+ New column → Enrichments**, map inputs, save, and run a row with keys configured: the cell fills and the log shows `Enrichment hit { provider }`. All providers missing leaves the cell blank; all erroring shows an error cell.
