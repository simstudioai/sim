---
description: Workflows and workspaces as code (workflow source, workspace source, the workflow SDK, the Code tab)
paths:
  - "packages/workflow-code/**"
  - "packages/workspace-code/**"
  - "packages/workflow-sdk/**"
  - "packages/table-cells/**"
  - "packages/workflow-persistence/src/save.ts"
  - "packages/sim-cli/src/commands/protocol/*source*"
  - "packages/sim-cli/src/commands/protocol/source-dir/**"
  - "packages/sim-cli/src/commands/protocol/workflow-dir.ts"
  - "packages/sim-cli/src/commands/protocol/stored-edges.ts"
  - "packages/sim-cli/src/commands/protocol/local-errors.ts"
  - "apps/sim/lib/workflows/code/**"
  - "apps/sim/lib/workflows/application/*source*"
  - "apps/sim/lib/workflows/application/source-pipeline/**"
  - "apps/sim/lib/workflows/api/source-*"
  - "apps/sim/lib/workspace-source/**"
  - "apps/sim/blocks/sdk-names/**"
  - "apps/sim/app/workspace/**/panel/components/code/**"
  - "apps/sim/app/api/workflows/*/source/**"
  - "apps/sim/app/api/v2/**/source/**"
  - "apps/sim/lib/api/contracts/workflow-source.ts"
  - "apps/sim/lib/api/contracts/v2/*source*"
  - "apps/sim/app/api/cron/cleanup-source-staging/**"
---

# Workflows and Workspaces as Code

A workflow prints to TypeScript and compiles back; a workspace prints to a directory of declarations and applies back. Read `packages/workflow-code/DESIGN.md` and `packages/workspace-code/DESIGN.md` before changing an engine or a format.

- User-facing behaviour (identity, stale, the three-way rule, promotion) is explained once, in `apps/docs/content/docs/workflows/code/how-it-works.mdx`; update it when an engine changes it.
- Naming: **code** names the feature and its engines (`workflow-code`, `lib/workflows/code/`, the Code tab); **source** names the artifact and operations on it (`readWorkflowSource`, `/source` routes, `lib/workspace-source/`). Follow the split rather than rename; a new module goes under a `code` folder if it's an engine, a `source` name if it's a use case or surface.

## Adding things

- **subBlock type**: `getSubBlockValueShape` (`apps/sim/tools/param-shape.ts`) silently defaults to `string`, and `packages/workflow-code/src/compile/catalog.test-helpers.ts` restates the rule flags; update both by hand.
- **Table column type** (after `/add-column-type`): three places restate the registry with no guard beyond tests: the `column.<type>()` helper in `packages/workflow-sdk/src/workspace/table.d.ts` (then regenerate embedded text), `valueType()` in `packages/workflow-sdk/src/codegen/workspace.ts` (defaults to `string`), and `TABLE_COLUMN_METADATA_KEYS` plus reader/printer in `packages/workspace-code/src/kinds/table.ts` for a type that owns metadata.
- **Workspace resource kind**: tsc walks you through `APPLY_ORDER`/`KIND_DIRS`/`WORKSPACE_KIND_SPECS`, codec, and adapter. These have no compile-time guard, and a miss ships a kind the CLI never type-checks or a workflow can't reference:
  - if workflows name it by key: `WORKFLOW_RESOURCE_KINDS`, the loader in `lib/workspaces/resource-keys.ts`, the manifest in `read-source-resources.ts` and `codegen/workspace.ts`, `PENDABLE_REFERENCES` in `source-pipeline/evaluate/finalize.ts`;
  - SDK `src/workspace/<kind>.d.ts` plus `index.d.ts`, and a cookbook example;
  - CLI `workspace-source-dir.ts`: `workspaceTsconfig` includes, the `AGENTS_GUIDE` section, `localDeclarations`.
- A kind whose resources workflows name a member of (an MCP server's tools) checks the member in its adapter's `checkRefs`. Secret-bearing fields print `stored()` or an env reference, never a value.
- **Field on an existing kind**: the field table entry is how the kind reads, prints, and fingerprints it. A field left out of the fingerprint makes an edit read as unchanged and silently drops it, so the kind's test fixture must set the field. A default mirrored from `apps/sim` (`DEFAULT_CHUNKING`) must match the server's, or every undeclared resource reads as changed.

## Formats and versions

- `.sim/lock.json`, `.sim/base.json`, and `workflow_source_meta` are `version: 1`: add optional fields without a bump, validators learn a field before writers emit it, unknown data goes under `x-` keys. A `workflow_source_meta` bump needs a data migration.
- Nothing upgrades an old version: a bump is a hard refusal until a migration exists. Lock and base fields are mirrored in the zod contracts (`workflowLockSchema`, `sourceBaseSchema` in `lib/api/contracts/workflow-source.ts`); keep them in step.
- Any change to canonicalize or a kind's `canonical()` output changes every stored fingerprint (`sf1:`, `rf1:`) and makes every checkout stale: treat it as a format change.
- Compile refuses any SDK major but the server's (`SDK_MAJOR`).

## Proof

Behaviour is proven by properties over the real registry (the corpus under `lib/workflows/code/corpus/`, properties in DESIGN.md "Proof") and apply integration tests against Postgres, not by restated unit tests.
