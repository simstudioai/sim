---
name: add-block
description: Create or update a Sim integration block with correct subBlocks, conditions, dependsOn, modes, canonicalParamId usage, outputs, and tool wiring. Use when working on `apps/sim/blocks/blocks/{service}.ts` or aligning a block with its tools.
argument-hint: <service-name>
---

# Add Block Skill

Create the block file at `apps/sim/blocks/blocks/{service}.ts`, configure every subBlock with its type, condition, and dependencies, and wire the tools.

Reference files, each read only when its trigger below applies:
- `references/subblock-types.md`: templates for every subBlock type, full `condition` / `dependsOn` / `required` syntax, `wandConfig`
- `references/credentials.md`: service-account pickers, credential-only successors, OAuth deployment availability
- `references/file-inputs.md`: file upload pairs and normalization
- `references/versioned-blocks.md`: V2 blocks and versioned tool selectors
- `references/examples.md`: a complete block, and connecting a block to triggers

## No guessed tool outputs

Block outputs mirror tool outputs. When a tool's response schema is neither documented nor live-verified, don't infer field names or JSON shapes — ask the user for sample responses or test credentials, limit the block to operations whose outputs are documented, or leave the uncertain outputs out and say exactly what remains unknown.

## Block Configuration Structure

```typescript
import { {ServiceName}Icon } from '@/components/icons'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { getScopesForService } from '@/lib/oauth/utils'

export const {ServiceName}Block: BlockConfig = {
  type: '{service}',                    // snake_case identifier
  name: '{Service Name}',               // Human readable
  description: 'Brief description',     // One sentence
  longDescription: 'Detailed description for docs',
  docsLink: 'https://docs.sim.ai/integrations/{service}',
  category: 'tools',                    // 'tools' | 'blocks' | 'triggers'
  integrationType: IntegrationType.X,   // Primary category (see IntegrationType enum)
  bgColor: '#HEXCOLOR',                 // Brand color
  icon: {ServiceName}Icon,

  // Auth mode
  authMode: AuthMode.OAuth,             // or AuthMode.ApiKey

  // Card summary sentences — see "Canvas Sentences" below
  canvasPresentation: {
    defaultTitle: '{Default Operation}',
    sentences: { byOperation: { /* one per operation dropdown option id */ } },
  },

  subBlocks: [
    // Define all UI fields here
  ],

  tools: {
    access: ['tool_id_1', 'tool_id_2'], // Array of tool IDs this block can use
    config: {
      tool: (params) => `{service}_${params.operation}`,  // Tool selector function
      params: (params) => ({
        // Transform subBlock values to tool params
      }),
    },
  },

  inputs: {
    // Required: the params the block accepts, keyed by tool param / canonical id
  },

  outputs: {
    // Define outputs available to downstream blocks
  },
}
```

## SubBlock Types Reference

**Critical:** Give every subblock a unique `id`: duplicates collide silently (the last definition wins). `blocks.test.ts` fails a duplicate within one condition unless the copies are a basic/advanced mode-swap pair, one basic plus trigger-mode copies, or all carry `canonicalParamId`. The only sanctioned cross-condition reuse is the hosted-key `apiKey` pair (`add-hosted-key` skill), where both fields deliberately share one value.

Common types: `short-input`, `long-input`, `dropdown` (static `options`, default via `value: () => 'create'`), `combobox`, `code` (`language: 'javascript' | 'json' | 'python' | 'shell'`), `oauth-input`, `channel-selector` / `project-selector` / `file-selector` / `user-selector` (each with `selectorKey`, `serviceId`, `dependsOn: ['credential']`), `switch`, `slider`, `table`, `file-upload`. A `password: true` short-input is only for legacy blocks or a secret with no saved-credential fit (model-provider keys, hosted-key pairs); a service token uses a saved credential.

Before writing a subBlock type you haven't used, or a compound `condition`, `dependsOn: { all, any }`, or `wandConfig`, read `references/subblock-types.md` for the templates and full syntax.

### OAuth/Credentials
```typescript
{
  id: 'credential',
  title: 'Account',
  type: 'oauth-input',
  canonicalParamId: 'oauthCredential',
  serviceId: '{service}',  // Must match OAuth provider service key
  requiredScopes: getScopesForService('{service}'),  // Import from @/lib/oauth/utils
  placeholder: 'Select account',
  required: true,
}
```

**Scopes:** Always use `getScopesForService(serviceId)` from `@/lib/oauth/utils` for `requiredScopes`. Never hardcode scope arrays — the single source of truth is `OAUTH_PROVIDERS` in `lib/oauth/oauth.ts`.

**Scope descriptions:** When adding a new OAuth provider, also add human-readable descriptions for all scopes in `SCOPE_DESCRIPTIONS` within `lib/oauth/utils.ts`.

**Service accounts:** a plain `oauth-input` already lists existing service accounts in its picker (outside trigger mode). `credentialKind` changes both which credentials the picker lists and which connect actions it offers: `'service-account'` lists only service accounts, `'any'` lists both kinds with a connect action for each. Before writing a service-account-only picker (`credentialKind: 'service-account'`, `mode: 'basic'`, an advanced twin) or using `credentialLabels` / `allowServiceAccounts`, read `references/credentials.md` → Service-account pickers.

**Deployment availability (every OAuth integration block):** a visible tools-category block with OAuth is deployment-gated through its `serviceId`. Before adding or changing an OAuth integration block, read `references/credentials.md` → OAuth deployment availability: one distinct OAuth `serviceId` per block; for browser OAuth (or a service-account path with `deploymentRequirement: 'oauth-client'`) it must resolve to an `OAUTH_CLIENT_CAPABILITIES` entry, while an independent service-account path needs none; new capabilities need env and `OAUTH_CLIENT_SETUP_FIELDS` entries, and a service with `serviceAccountProviderId` needs `bun run generate:deployment-config` (never hand-edit the generated map). Missing capability metadata is a runtime configuration error, not a reason to make the integration silently available.

### Credential-only successor (replacing inline secrets)

A block that takes a secret inline keeps running for existing workflows; the saved-credential version is a new block type (`service_v2`) that spreads the legacy block and calls `withSavedCredential` (`blocks/utils.ts`), kept an object literal with the picker written inline because the docs generator reads the source text. The legacy block changes only by `hideFromToolbar: true` and `sunset: { status: 'legacy', replacedBy: 'service_v2' }`. Before writing one, read `references/credentials.md` → Credential-only successor for the template, the `required` / `params` options, and the `serializer/saved-credentials.test.ts` and hard-coded-type follow-ups.

## File Input Handling

A block that accepts files uses a basic `file-upload` / advanced `short-input` pair sharing one `canonicalParamId`, where the advanced side is *only* a reference to a file from a previous block (Gmail `attachmentFiles` / `attachments` is the reference implementation). Normalize with `normalizeFileInput` in `tools.config.params` (never `tools.config.tool`), reading the **canonical** id — the serializer deletes the subblock ids — and declare the canonical id in `inputs` with `type: 'json'`. Before adding any file input, read `references/file-inputs.md`: it covers why the pair must stay one logical thing, mutually exclusive alternatives, where the value lives at runtime, and multiple files.

## Conditions, dependsOn, required

- `condition: { field, value }` shows a field when `field` equals `value`; an array `value` means OR, `not: true` negates, and `and: { field, value, not? }` adds a clause that must also hold (AND).
- `dependsOn: ['credential', 'projectId']` enables the field only when all are set and refetches its options when they change; `{ all: [...], any: [...] }` requires every `all` and at least one `any`.
- `required` is a boolean or a condition (`{ field: 'operation', value: ['create', 'update'] }`).

## Mode Pattern (Basic vs Advanced)

### Mode Options
- `'basic'` - Only in basic view (default UI)
- `'advanced'` - Only in advanced view
- `'both'` - Both views (default if not specified)
- `'trigger'` - Only in trigger configuration
- `'trigger-advanced'` - The advanced side of a trigger field (a canonical pair member, or a standalone field under the block-level advanced toggle)

### canonicalParamId Pattern

Maps multiple UI fields to a single serialized parameter:

```typescript
// Basic mode: Visual selector
{
  id: 'channel',
  title: 'Channel',
  type: 'channel-selector',
  mode: 'basic',
  canonicalParamId: 'channel',  // Both map to 'channel' param
  dependsOn: ['credential'],
}

// Advanced mode: Manual input
{
  id: 'channelId',
  title: 'Channel ID',
  type: 'short-input',
  mode: 'advanced',
  canonicalParamId: 'channel',  // Both map to 'channel' param
  placeholder: 'Enter channel ID manually',
}
```

In basic mode the `channel` selector value becomes `params.channel`; in advanced mode the `channelId` value does. The serializer consolidates based on the current mode.

**Constraints (block-wide):**
- `canonicalParamId` may equal only the `id` of a member of its own group, as `channel` does above; it must never equal any other subblock's `id`. (`blocks.test.ts` enforces the case of a subblock with no `canonicalParamId`.)
- One canonical id links exactly one basic/advanced pair for one logical parameter. Groups are keyed by canonical id across every subblock and hold one `basicId`, so two operations that each need a pair need two canonical ids.
- All members of a group share the same `required` status.

## WandConfig

Use `wandConfig` on fields that are hard to fill by hand — timestamps (`generationType: 'timestamp'` injects the current date), comma-separated ID lists, complex query strings. Keep the prompt specific about the return format (e.g. 'Return ONLY the ISO 8601 timestamp string'). The config shape and generation types are in `references/subblock-types.md` → WandConfig Pattern.

## Tools Configuration

**Write operation ids and tool ids as string literals** in the `operation` dropdown `options` and
`tools.access`, never through constants (`id: SEARCH`, `access: [SEARCH]`). `scripts/generate-docs.ts`
reads them from source with regexes, so a constant parses as empty: the docs page loses its whole
Actions section and the integration catalog ships blank operation descriptions. `generate:docs` now
fails on an id it can't read (in `tools.access` only, a spread of a same-file `const` string array is resolved).

**Preferred:** Use tool names directly as dropdown option IDs to avoid switch cases:
```typescript
// Dropdown options use tool IDs directly
options: [
  { label: 'Create', id: 'service_create' },
  { label: 'Read', id: 'service_read' },
]

// Tool selector just returns the operation value
tool: (params) => params.operation,
```

### With Parameter Transformation
```typescript
tools: {
  access: ['service_action'],
  config: {
    tool: (params) => 'service_action',
    params: (params) => ({
      id: params.resourceId,
      data: typeof params.data === 'string' ? JSON.parse(params.data) : params.data,
    }),
  },
}
```

## Outputs Definition

Block outputs (`OutputFieldDefinition` in `packages/workflow-types/src/blocks.ts`) support `type` ('string', 'number', 'boolean', 'json', 'array', 'file', 'file[]', 'any'), `description`, an optional visibility `condition`, an optional `hiddenFromDisplay` flag, `properties` (the members of a `json` output), and `items` (the element shape of an `array` output). `optional: true` is tool-output-only.

An output that only some operations return gets `condition: { field: 'operation', value: 'op' }` (or an array of ops) so the tag dropdown offers it only for those operations (`evaluateOutputCondition` in `lib/workflows/blocks/outputs.ts`); outputs every operation returns get none. The condition must admit every operation whose tool returns that output, or `blocks.test.ts` → Output conditions fails. Copy `google_docs.ts`.

### Typed JSON and Array Outputs

When you know the shape in advance, declare it with `properties` (for `json`) or `items` (for `array`) so downstream blocks know which fields are available. Use a bare `json` with the fields named in the `description` only when the shape is dynamic:

```typescript
outputs: {
  // BAD: Opaque json with no info about what's inside
  plan: { type: 'json', description: 'Zone plan information' },

  // GOOD: Declare the known fields
  plan: {
    type: 'json',
    description: 'Zone plan information',
    properties: {
      id: { type: 'string', description: 'Plan ID' },
      name: { type: 'string', description: 'Plan name' },
    },
  },
  buckets: {
    type: 'array',
    description: 'Buckets in the region',
    items: {
      type: 'json',
      properties: { bucketKey: { type: 'string', description: 'Bucket key' } },
    },
  },
}
```

## V2 Block Pattern

A V2 block replaces a V1 block that stays registered for existing workflows. The V1 block gets `name: 'Service (Legacy)'` (unless it is a credential-only successor's predecessor, where neither is renamed), `hideFromToolbar: true`, and `sunset: { status: 'legacy', replacedBy: 'service_v2' }` — required: `check-block-registry` fails a legacy block with no `replacedBy`, one whose target does not exist, or one whose target is itself sunset or still `preview`. Before writing a V2 block or a `createVersionedToolSelector`, read `references/versioned-blocks.md`.

## Registering Blocks

Register the block in `apps/sim/blocks/registry-maps.ts` — add the import and an entry to each map alphabetically:

```typescript illustrative
import { ServiceBlock, ServiceBlockMeta } from '@/blocks/blocks/{service}'

export const BLOCK_REGISTRY: Record<string, BlockConfig> = {
  // ... existing blocks ...
  service: ServiceBlock,
}

export const BLOCK_META_REGISTRY: Record<string, BlockMeta> = {
  // ... existing metas ...
  service: ServiceBlockMeta,
}
```

## Examples and triggers

For a complete OAuth block with four operations, read `references/examples.md` → Complete Example. If the service supports webhooks, set `triggers: { enabled: true, available: [...] }` and spread each trigger's `getTrigger(id).subBlocks` after the tool subBlocks (`references/examples.md` → Connecting Blocks with Triggers); create the triggers with the `/add-trigger` skill.

## Icon Requirement

If the icon doesn't already exist in `@/components/icons.tsx`, **do NOT search for it yourself**. After completing the block, ask the user to provide the SVG:

```
The block is complete, but I need an icon for {Service}.
Please provide the SVG and I'll convert it to a React component.

You can usually find this in the service's brand/press kit page, or copy it from their website.
```

When converting the SVG: a **monochrome** logo (single white or black mark) must use `fill='currentColor'`, never a hardcoded `#fff`/`#000000`. Block icons render both inside their `bgColor` tile and "bare" on a neutral page (the home Suggested actions list) in light and dark mode; a hardcoded white/black mark goes invisible bare on the matching background. Multi-color brand logos keep their own fills. Verify with `bun run check:bare-icons`.

## Advanced Mode for Optional Fields

Basic mode shows what an operation needs to run; optional fields go in `mode: 'advanced'` so they don't clutter it: optional list and search filters (status, assignee, label, tag, even when the API documents them prominently), pagination tokens, time range filters (start/end time), sort order options, reply settings, rarely used IDs (e.g., reply-to tweet ID, quote tweet ID), and max results / limits. Example in `references/subblock-types.md` → Advanced mode for optional fields.

## BlockMeta (Required)

Every block file must export a `{Service}BlockMeta` alongside the block — **minimum 7 templates**. Look at existing examples in `apps/sim/blocks/blocks/` (e.g. `browser_use.ts`, `google_sheets.ts`) for the pattern.

```typescript
import type { BlockMeta } from '@/blocks/types'

export const {Service}BlockMeta = {
  tags: ['tag1', 'tag2'],                  // IntegrationTag[]
  url: 'https://{service}.com',            // external service homepage (verify it resolves) — NOT docs.sim.ai
  templates: [
    {
      icon: {Service}Icon,
      title: '{Service} <use-case>',        // 2–5 words
      prompt: 'Build a workflow that...',   // specific use case, 1–3 sentences
      modules: ['agent', 'workflows'],      // 'agent' | 'workflows' | 'tables' | 'files' | 'scheduled' | 'knowledge-base'
      category: 'operations',              // 'operations' | 'marketing' | 'sales' | 'engineering' | 'productivity' | 'support' | 'popular'
      tags: ['automation'],
      alsoIntegrations: ['slack'],         // optional — other block IDs referenced in the prompt
      featured: true,                      // optional
    },
    // ... at least 6 more
  ],
  skills: [                                // SuggestedSkill[] — 3–5 mainstream, 2–3 niche
    {
      name: 'summarize-thread',            // kebab-case, ≤64 chars, unique, verb-led
      description: 'One line: what it does and when to use it.',  // ≤1024 chars
      content:
        '# Summarize Thread\n\n...\n\n## Steps\n1. ...\n\n## Output\n...',  // markdown
    },
    // ... more
  ],
} as const satisfies BlockMeta
```

Derive templates from the service's real use cases. Each prompt should name a concrete trigger, transformation, and output — not a generic description of what the service does.

`skills` are curated, ready-to-add agent skills shown on the integration's detail page (users click **Add** to create them in their workspace). Two hard rules:

- **Ground every skill in operations the block actually exposes** — cross-check each skill's steps against `tools.access`. Never describe an action the integration cannot perform.
- **Derive skills from real, popular use cases found online — never invent them.** Web-search the service's documented use cases (vendor use-case/solutions pages, official docs describing the workflow, reputable "top automations for X" articles) and only add a skill you can source as something people genuinely do with the service. Do not hallucinate skills.

## Canvas Sentences

Every block declares a one-line prose summary that replaces its card's field rows:

```
Slack                                    ← header (already names the block)
Post ⟨Ship it 🚀⟩ to ⟨#eng⟩              ← the sentence; ⟨…⟩ are live value chips
```

Write one `byOperation` entry per operation dropdown option (or a single `default`
when the block has no operation dropdown).

**The full authoring contract — voice, structure, and the four mistakes that break
cards silently — is `apps/sim/blocks/AGENTS.md` → "Canvas sentences". Read it
before writing any.** Two of those four are worth repeating here, because both
are invisible at runtime:

1. A clause naming only one member of a `canonicalParamId` pair drops the sentence
   for every advanced-mode user. List all members:
   `field: ['channelSelector', 'manualChannel']`.
2. A clause referencing a subblock whose `condition` excludes that operation can
   never render.

Validate before finishing:

```bash
bun run apps/sim/scripts/check-canvas-sentences.ts --block={service}
```

## Generated artifacts

When adding or changing `sunset.replacedBy`, run `bun run generate:block-successors` and commit
`apps/sim/lib/permission-groups/block-successors.generated.ts`. Authorization uses this generated
map to resolve legacy and current block IDs consistently without importing the executable registry.
Verify it with `bun run check:block-successors`.

A new block type also needs `bun run generate:sdk-names` (commit the new `apps/sim/blocks/sdk-names/<type>.json` and the regenerated `apps/sim/blocks/sdk-names.generated.ts`; names are add-only, and a merge conflict in the generated module is resolved by rerunning the generator) so workflow source gets a typed builder for it; `check:sdk-names` fails CI until it runs.

Adding a block on its own needs no **tool metadata** regeneration — a block references existing
tool IDs through `tools.access` and does not change any tool's shape.

But if the same change also adds, edits **or removes** a tool, run `bun run generate:tool-metadata` and commit the result, or CI fails on stale artifacts. That matters here because a block's `outputs` are authored to match its tools' outputs, and the UI reads those from the generated metadata, not the executable registry — an unregenerated tool change makes the block's outputs disagree with what the panel renders. See `.agents/skills/tool-registry-boundary/SKILL.md`.

A visible integration block does require the generated integration catalog and docs to be refreshed:
`bun run generate:tool-metadata` (only when a tool changed), `bun run generate:docs`,
`bun run generate:deployment-config`, `bun run generate:platform-integration-metadata` (the
Platform integration catalog), then `bun run check:audits`. Also run
`bun run apps/sim/scripts/check-block-registry.ts origin/staging` (CI runs it outside `check:audits`). Commit the
full generator output. For what each check verifies, see the `validate-integration` skill →
Regenerate Derived Artifacts.

## Checklist Before Finishing

- [ ] `integrationType` is set to the correct `IntegrationType` enum value
- [ ] `{Service}BlockMeta.tags` lists every applicable `IntegrationTag` (tags live on the meta, not the block)
- [ ] All subBlocks have `id`, `title` (except switch), and `type`
- [ ] Conditions use correct syntax (field, value, not, and)
- [ ] DependsOn set for fields that need other values
- [ ] Required fields marked correctly (boolean or condition)
- [ ] OAuth inputs have correct `serviceId` and `requiredScopes: getScopesForService(serviceId)`
- [ ] Every OAuth `serviceId` resolves through `resolveOAuthClientCapabilityId()` to the correct `OAUTH_CLIENT_CAPABILITIES` entry
- [ ] Any new OAuth capability fields exist in `apps/sim/lib/core/config/env.ts`
- [ ] If the OAuth service supports service accounts, `SERVICE_ACCOUNT_METADATA_BY_OAUTH_SERVICE_ID` matches its canonical `serviceAccountProviderId` and deployment requirement
- [ ] Scope descriptions added to `SCOPE_DESCRIPTIONS` in `lib/oauth/utils.ts` for any new scopes
- [ ] Tools.access lists all tool IDs (snake_case)
- [ ] Tools.config.tool returns correct tool ID (snake_case)
- [ ] Outputs match tool outputs
- [ ] Block + meta registered in registry-maps.ts (`BLOCK_REGISTRY` / `BLOCK_META_REGISTRY`)
- [ ] If `sunset.replacedBy` changed: regenerated and committed the block successor map; `bun run check:block-successors` passes
- [ ] If any tool was added, changed or removed alongside the block: ran `bun run generate:tool-metadata` and committed the artifacts
- [ ] Ran `bun run generate:docs`, reviewed the generated diff, and committed the integration catalog changes
- [ ] `bun run check:integration-catalog` passes
- [ ] Ran `bun scripts/sync-platform-integration-metadata.ts` and committed its output; `bun run check:platform-integration-metadata` passes
- [ ] `bun run check:docs` passes (CI gate — fails on any stale generated docs page)
- [ ] If icon missing: asked user to provide SVG
- [ ] If triggers exist: `triggers` config set, trigger subBlocks spread
- [ ] Optional/rarely-used fields, including optional list filters, set to `mode: 'advanced'`
- [ ] Timestamps and complex inputs have `wandConfig` enabled
- [ ] Exported `{Service}BlockMeta` with at least 7 templates
- [ ] `url` set on `{Service}BlockMeta` to the external service's verified homepage (omit only for first-party blocks with no external service)
- [ ] `skills` added to `{Service}BlockMeta`, each grounded in `tools.access` and sourced from a real online use case (not invented)
- [ ] `canvasPresentation.sentences` covers every operation, and `bun run apps/sim/scripts/check-canvas-sentences.ts --block={service}` passes with 100% coverage

## Final Validation (Required)

Validate the block against every tool in `tools.access`:

1. **Read each tool definition** in `tools.access`
2. **For each tool, verify the block has correct:**
   - SubBlock inputs that cover all required tool params (with correct `condition` to show for that operation)
   - SubBlock input types that match the tool param types (e.g., dropdown for enums, short-input for strings)
   - Each subBlock (or its `canonicalParamId`) is named exactly after the tool param it fills. A required `user-only` param that is only renamed in `tools.config.params` fails `bun run apps/sim/scripts/check-block-registry.ts origin/staging`; remap only optional or `user-or-llm` params
   - Type coercions in `tools.config.params` for any params that need conversion (Number(), Boolean(), JSON.parse())
3. **Verify block outputs** cover the key fields returned by all tools
4. **Verify conditions** — each subBlock should only show for the operations that actually use it
5. **Verify `{Service}BlockMeta` is exported** with at least 7 templates, each having `icon`, `title`, `prompt`, `modules`, `category`, and `tags`
6. **List any tool outputs still unknown** rather than guessing block outputs
7. **Verify the tool execution boundary** — blocks never create or call API routes. Every referenced
   tool must already be either a registered `InternalToolConfig.operation` or an absolute external
   HTTP(S) `ToolConfig.request`. If transport needs to change, use the `add-tools` skill; never add a
   same-origin `/api/...` hop or a `directExecution` property from the block.
8. **Verify every tool declares `effect`** — the block's catalog `effect` (and its per-operation
   `operationEffects`) is derived from them, so a mislabelled tool misreports the block to agents
   and Assistant. Fix the tool with the `add-tools` rules (Declaring the effect), never the block.

## Option Lists: `selectorKey` or `options`, never a per-block fetcher

A sub-block gets its choices from exactly one of two places. There is no third.

**`selectorKey` — every remote list.** Use the `add-selector` skill to add browser-safe metadata in
`apps/sim/lib/selectors/manifest.ts`. Attach `provider-server` selectors under
`apps/sim/lib/selectors/server/providers/` and `internal-server` selectors in
`apps/sim/lib/selectors/server/internal.ts`. Point the sub-block at that key. All remote selectors
execute through `selectors.execute`; never add a client provider module or selector-only fetch route.
Examples of both kinds are in `references/subblock-types.md` → Option list examples.

Give the credential sub-block `canonicalParamId: 'oauthCredential'`; it is the line people forget. The
shared context builder projects only active `dependsOn` values and keys canonical pairs by their
canonical id. Exact environment references such as `{{GMAIL_CREDENTIAL_ID}}` stay unresolved in the
browser and are resolved only by the authorized server executor. The builder does not infer a
nonstandard credential id from `type: 'oauth-input'`; give it
`canonicalParamId: 'oauthCredential'`, or declare an explicit manifest `sourceFields` alias when a
legacy source id must be retained.

**`options` — everything else.** A static array, or a pure function of the block's own values for a list that narrows to a sibling's selection. No I/O.

**Never fetch inside `options`, and never reach into the stores from a block definition.** A fetcher that resolves its credential with `readSubBlockValue(blockId, ...)` only works on the canvas — every surface that is not the editor gets an empty list.

Two rules the checks enforce:

- **Selector query keys contain no context values.** This includes credential IDs, raw secrets,
  unresolved references, and hashes of those values; the shared facade uses an opaque local revision.
- **A sub-block that `dependsOn` a credential / knowledge-base / table selector must be reconfigurable at fork-sync time** — a `selectorKey`, a canonical pair whose basic member is a selector, or a `short-input`/`long-input`. `bun run check:fork-dependent-coverage` fails otherwise, because a fork sync clears those fields on every push and an unofferable one can never be set anywhere that sticks.
