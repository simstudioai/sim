---
name: tool-registry-boundary
description: Keep the executable tool registry out of client-reachable module graphs — when to read `@/tools/metadata` instead of `getTool`, how to measure whether an import edge pulls the registry, and how to regenerate the metadata artifacts. Use when touching `apps/sim/tools/registry.ts`, `tools/utils.ts`, `tools/params.ts`, or anything that calls `getTool`.
---

# Tool Registry Boundary

> Client-reachable code reads tool **metadata**. Only code that actually executes a tool imports the **registry**.

`@/tools/registry` is a ~15,000-line barrel importing 7,000+ tools. External `ToolConfig` entries mix plain data (`params`, `outputs`, `name`) with request/response closures that reach SDK clients, API helpers, and parsers; `InternalToolConfig` entries load their server implementation through `lib/internal/tool-operations/registry.server.ts`. Reaching the barrel costs thousands of additional modules (re-measure with `--verbose`). `getTool()` returns the whole `ExecutableToolConfig`, so a single `getTool` import in a client-reachable file drags all of it in.

## Which module to import

| you need | import | notes |
| --- | --- | --- |
| whether a tool id exists | `hasToolId` from `@/tools/tool-ids` | the cheapest module |
| to resolve an unversioned name | `resolveToolId` from `@/tools/tool-ids` | |
| every tool id | `getToolIds` from `@/tools/tool-ids` | |
| a tool's params | `getToolParams` / `getToolMetadata` from `@/tools/metadata` | several MB |
| a tool's declared outputs | `getToolOutputsMetadata` from `@/tools/metadata-outputs` | several MB, separate on purpose |
| to **execute** a tool | `getTool` from `@/tools/utils`, or `getToolAsync` from `@/tools/utils.server` (async/workspace-context lookup) | server paths only |

Ids are their own artifact because resolution and existence checks need only the key set; outputs are their own because they are the larger half of the data with a single consumer. `@/tools/metadata` and `@/tools/metadata-outputs` both resolve ids through `@/tools/tool-ids`, which keeps them independent: never re-export one from another, or every caller pays for all three.

All lookups guard with `Object.hasOwn`: a bare bracket lookup on a `JSON.parse` result returns inherited members, so `getToolMetadata('constructor')` would answer with a *function*.

## The generated artifacts

`apps/sim/tools/generated/tool-ids.ts`, `tool-metadata.ts` and `tool-outputs.ts` are produced by `scripts/sync-tool-metadata.ts`. Never hand-edit them; after adding a tool or changing its `params`/`outputs`, regenerate and commit:

```bash
bun run generate:tool-metadata   # after adding/changing a tool
bun run check:tool-metadata      # what CI runs; fails if stale
```

Four measured properties that are easy to undo by accident:

- **The data is a JSON string parsed at runtime, not an imported `.json` and not an object literal.** With `resolveJsonModule` (enabled here), a `.json` import makes TypeScript infer a literal type for every entry and took `tsc --noEmit` from 12.6s to 8m07s. An ambient `declare module` does not short-circuit it, and an object literal costs the same. Do not "clean this up" into a `.json` import.
- **The generator refuses to emit function values.** Adding a field with a closure to `METADATA_FIELDS` fails generation rather than shipping executable config to the client. `hosting` and `schemaEnrichment` are excluded for this reason (`hosting.enabled`, `pricing`, and `enrichSchema` are functions); they are server-only.
- **Empty param entries are stripped.** The registry contains one (`stt_deepgram_v2`), which crashes callers that read `param.type` while iterating.
- **Lookups resolve versions.** `getTool` maps an unversioned name onto the newest version, and a few hundred tools are versioned; a plain key lookup would silently report them missing. `resolveToolId` reproduces that against the id set and is differentially tested against the original.

## Testing code that reads tool metadata

`@/tools/metadata` and `@/tools/metadata-outputs` are mocked globally in `apps/sim/vitest.setup.ts` and return `undefined`; never `vi.mock` them again (`check:test-patterns` fails a `global-remock`). Install fixtures on the global mock instead:

```ts
import { toolsMetadataMock } from '@sim/testing/mocks/blocks.mock'
import { getToolMetadata } from '@/tools/metadata'

vi.mocked(getToolMetadata).mockImplementation(toolsMetadataMock.getToolMetadata)
```

Do the same for `getToolParams`. `vi.mock('@/tools/utils', () => toolsUtilsMock)` controls only `getTool`. Both mocks share `mockToolConfigs`, so together they give one consistent tool universe. To check a mock is load-bearing, change a fixture value to a sentinel and confirm the test fails.

## The guard

`bun run check:tool-registry-boundary` (in `check:audits`) walks the module graph from each workspace route and fails if `@/tools/registry` is reachable, printing the import chain that reintroduced it. There is no allowlist: find the symbol the offending file actually needs and move it to a registry-free module (e.g. `tools/merge-params.ts`).

It also ratchets per-route module counts against `scripts/check-tool-registry-boundary.baseline.json`: `--check` (what CI runs) fails when an entry exceeds its baseline by more than `max(25 modules, 2%)`, naming the responsible import chain, so it catches graph growth that never touches `@/tools/registry`. `--verbose` prints the counts. When growth is deliberate, re-record with `--update-baseline` and commit the JSON; re-record after a shrink too, or the win is silently spendable again.

It also fails when a workspace page other than the workflow editor loads the block registry (`blocks/registry-maps`) with the page, through a static import or `require` from one of its `'use client'` modules. Read block names, icons and visibility from `@/blocks/display` (generated by `bun run generate:block-display`), and load anything that needs full block configs with `import()` when it is used.

## Verifying an edge actually got cut

The registry is reached through several redundant paths, so cutting one edge changes nothing until all are gone. Measure the route, not the file you edited:

1. From the entry you care about, follow `import` and `export … from` (skipping `import type`), resolving `@/` against `apps/sim`.
2. Check whether `apps/sim/tools/registry.ts` is in the reachable set, and print the parent chain if it is.
3. Compare the reachable module count before and after (`--verbose`).

## Adding a new caller

If the caller reads `params`, `outputs`, `name`, `description`, or only checks existence, it uses `@/tools/metadata` (or `@/tools/tool-ids`), even on a path that is server-only today: a future client import would silently re-attach the registry to the graph.

If it genuinely executes (builds an external request, transforms a response, or dispatches a registered internal operation), use `getTool`, and keep that file off client-reachable paths.
