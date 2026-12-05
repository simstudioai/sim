---
name: tool-registry-boundary
description: Keep the executable tool registry out of client-reachable module graphs — when to read `@/tools/metadata` instead of `getTool`, how to measure whether an import edge pulls the registry, and how to regenerate the metadata artifacts. Use when touching `apps/sim/tools/registry.ts`, `tools/utils.ts`, `tools/params.ts`, or anything that calls `getTool`.
---

# Tool Registry Boundary

Keep the 5,000+-tool executable registry out of module graphs that don't execute tools. `check:tool-registry-boundary` fails with the import chain when one does; this skill covers choosing the import and fixing a failure.

## Which module to import

| You need | Import | Cost |
| --- | --- | --- |
| whether a tool id exists | `hasToolId` from `@/tools/tool-ids` | ~170 KB, the cheapest |
| to resolve an unversioned name, or every id | `resolveToolId` / `getToolIds` from `@/tools/tool-ids` | |
| a tool's params | `getToolParams` / `getToolMetadata` from `@/tools/metadata` | ~8 MB |
| a tool's declared outputs | `getToolOutputsMetadata` from `@/tools/metadata-outputs` | ~8 MB, separate on purpose |
| to **execute** a tool | `getTool` (`@/tools/utils`) or `getToolAsync` (`@/tools/utils.server`) | the whole registry; server paths only |

`@/tools/metadata` and `@/tools/metadata-outputs` both resolve ids through `@/tools/tool-ids`, which keeps them independent of each other: never re-export one from another, or every caller pays for all three.

A caller that reads `params`, `outputs`, `name` or `description`, or only checks existence, uses metadata, **even on a path you believe is server-only**: a future client import would silently re-attach the registry. Only code that builds a request, transforms a response, or dispatches an internal operation uses `getTool`, and that file stays off client-reachable paths.

The generated artifacts under `apps/sim/tools/generated/` come from `bun run generate`; never hand-edit them.

## Generated data

The metadata modules hold the tool data as one JSON string parsed at runtime. A `.json` import (or an object literal) makes `tsc` infer a literal type for every entry, about 38x slower; an ambient `declare module` doesn't help. Don't "clean it up" into a `.json` import.

## Tests

`@/tools/metadata` and `@/tools/metadata-outputs` are globally mocked to return `undefined`. Install fixtures on the global mock: `vi.mocked(getToolMetadata).mockImplementation(toolsMetadataMock.getToolMetadata)` (from `@sim/testing/mocks/blocks.mock`), same for `getToolParams`. `toolsUtilsMock` controls only `getTool`; both share `mockToolConfigs`, giving one consistent tool universe. If unsure a mock is load-bearing, set a fixture value to a sentinel and confirm the test fails.

## When the guard fails

- There is no allowlist. Find the symbol the offending file actually needs and move it to a registry-free module (e.g. `tools/merge-params.ts`).
- Measure the route, not the file you edited: the registry is reached through several redundant edges, so cutting one changes nothing until all are gone. `--verbose` prints per-route module counts before and after.
- The command also ratchets module counts; re-record with `--update-baseline` when growth is deliberate, and after a shrink too, or the win is silently spendable again.
