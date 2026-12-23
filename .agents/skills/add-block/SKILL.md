---
name: add-block
description: Create or update a Sim integration block with correct subBlocks, conditions, dependsOn, modes, canonicalParamId usage, outputs, and tool wiring. Use when working on `apps/sim/blocks/blocks/{service}.ts` or aligning a block with its tools.
argument-hint: <service-name>
---

# Add Block

Create `apps/sim/blocks/blocks/{service}.ts`: configure every subBlock with its type, condition, and dependencies, wire the tools, export the `BlockMeta`, register both, and regenerate the derived artifacts.

Follow `.claude/rules/sim-integrations.md` → Hard rules (unique subblock ids, `canonicalParamId` constraints, one concept per canonical pair, option lists, `integrationType`); read it first if it isn't already loaded. This skill doesn't repeat them.

Reference files, each read only when its trigger below applies:
- `references/subblock-types.md`: templates for every subBlock type, full `condition` / `dependsOn` / `required` syntax, `wandConfig`, option-list examples
- `references/credentials.md`: service-account pickers, credential-only successors, OAuth deployment availability
- `references/file-inputs.md`: file upload pairs and normalization
- `references/versioned-blocks.md`: V2 blocks and versioned tool selectors
- `references/examples.md`: a complete block, and connecting a block to triggers

## 1. Read the tools first

Read every tool the block will list in `tools.access`. Block outputs mirror tool outputs: when a tool's response schema is neither documented nor live-verified, don't infer field names or JSON shapes. Ask the user for sample responses or test credentials, limit the block to operations whose outputs are documented, or leave the uncertain outputs out and say exactly what remains unknown.

## 2. Block structure

```typescript
import { {ServiceName}Icon } from '@/components/icons'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { getScopesForService } from '@/lib/oauth/utils'

export const {ServiceName}Block: BlockConfig = {
  type: '{service}',                    // snake_case
  name: '{Service Name}',
  description: 'Brief description',     // one sentence
  longDescription: 'Detailed description for docs',
  docsLink: 'https://docs.sim.ai/integrations/{service}',
  category: 'tools',                    // 'tools' | 'blocks' | 'triggers'
  integrationType: IntegrationType.X,   // primary category
  bgColor: '#HEXCOLOR',                 // brand color
  icon: {ServiceName}Icon,
  authMode: AuthMode.OAuth,             // or AuthMode.ApiKey
  canvasPresentation: {                 // step 6
    defaultTitle: '{Default Operation}',
    sentences: { byOperation: { /* one per operation option id */ } },
  },
  subBlocks: [],                        // step 3
  tools: { access: [], config: { tool: (params) => params.operation, params: (params) => ({}) } },
  inputs: {},                           // params the block accepts, keyed by tool param / canonical id
  outputs: {},                          // step 5
}
```

## 3. SubBlocks

Every subBlock has a unique `id` (`sim-integrations.md`), a `type`, and a `title` (except `switch`).

Common types: `short-input`, `long-input`, `dropdown` (static `options`, default via `value: () => 'create'`), `combobox`, `code` (`language: 'javascript' | 'json' | 'python' | 'shell'`), `oauth-input`, `channel-selector` / `project-selector` / `file-selector` / `user-selector` (each with `selectorKey`, `serviceId`, `dependsOn: ['credential']`), `switch`, `slider`, `table`, `file-upload`. A `password: true` short-input is only for legacy blocks or a secret with no saved-credential fit (model-provider keys, hosted-key pairs); a service token uses a saved credential. Before writing a type you haven't used, or a compound `condition`, `dependsOn: { all, any }`, or `wandConfig`, read `references/subblock-types.md`.

### Credentials

```typescript
{
  id: 'credential',
  title: 'Account',
  type: 'oauth-input',
  canonicalParamId: 'oauthCredential',
  serviceId: '{service}',                             // the OAuth provider service key
  requiredScopes: getScopesForService('{service}'),
  placeholder: 'Select account',
  required: true,
}
```

- `requiredScopes` always comes from `getScopesForService(serviceId)`; never hardcode a scope array (the source of truth is `OAUTH_PROVIDERS` in `lib/oauth/oauth.ts`). A new OAuth provider also needs a description for every scope in `SCOPE_DESCRIPTIONS` (`lib/oauth/utils.ts`).
- `canonicalParamId: 'oauthCredential'` is the line people forget: selector context is keyed by it (step 3 → Option lists).
- **Service accounts:** a plain `oauth-input` already lists existing service accounts (outside trigger mode). `credentialKind: 'service-account'` lists only service accounts; `'any'` lists both kinds with a connect action for each. Before writing a service-account-only picker or using `credentialLabels` / `allowServiceAccounts`, read `references/credentials.md` → Service-account pickers.
- **Deployment availability (every OAuth integration block):** before adding or changing one, read `references/credentials.md` → OAuth deployment availability. One distinct OAuth `serviceId` per block; for browser OAuth (or a service-account path with `deploymentRequirement: 'oauth-client'`) it must resolve through `resolveOAuthClientCapabilityId()` to an `OAUTH_CLIENT_CAPABILITIES` entry. Missing capability metadata is a runtime configuration error, not a reason to make the integration silently available.

### Credential-only successor

Replacing a block that takes a secret inline: a new `service_v2` type that spreads the legacy block and calls `withSavedCredential` (`blocks/utils.ts`); the legacy block changes only by `hideFromToolbar: true` and `sunset: { status: 'legacy', replacedBy: 'service_v2' }`. Read `references/credentials.md` → Credential-only successor first.

### Files

A block that accepts files uses a basic `file-upload` / advanced `short-input` pair sharing one `canonicalParamId`, where the advanced side is *only* a reference to a file from a previous block (Gmail `attachmentFiles` / `attachments` is the reference implementation). Normalize with `normalizeFileInput` in `tools.config.params` (never `tools.config.tool`), reading the **canonical** id (the serializer deletes the subblock ids), and declare the canonical id in `inputs` with `type: 'json'`. Read `references/file-inputs.md` before adding any file input.

### Conditions, dependsOn, required

- `condition: { field, value }` shows a field when `field` equals `value`; an array `value` means OR, `not: true` negates, and `and: { field, value, not? }` adds a clause that must also hold. Show each subBlock only for the operations that use it.
- `dependsOn: ['credential', 'projectId']` enables the field only when all are set and refetches its options when they change; `{ all: [...], any: [...] }` requires every `all` and at least one `any`.
- `required` is a boolean or a condition (`{ field: 'operation', value: ['create', 'update'] }`).

### Modes and canonicalParamId

`mode`: `'basic'`, `'advanced'`, `'both'` (default), `'trigger'`, or `'trigger-advanced'` (the advanced side of a trigger field: a canonical pair member, or a standalone field under the block-level advanced toggle).

Basic mode shows what an operation needs to run. Put optional fields in `mode: 'advanced'`: optional list and search filters (status, assignee, label, tag, even when the API documents them prominently), pagination tokens, time ranges, sort order, reply settings, rarely used IDs, and max results / limits.

`canonicalParamId` maps a basic/advanced pair to one serialized param; the serializer keeps the active mode's value:

```typescript
{ id: 'channel', title: 'Channel', type: 'channel-selector', mode: 'basic',
  canonicalParamId: 'channel', dependsOn: ['credential'] },
{ id: 'channelId', title: 'Channel ID', type: 'short-input', mode: 'advanced',
  canonicalParamId: 'channel', placeholder: 'Enter channel ID manually' },
```

The block-wide constraints (group membership, one pair per canonical id, shared `required`) are in `sim-integrations.md`.

### wandConfig

Add `wandConfig` to fields that are hard to fill by hand: timestamps (`generationType: 'timestamp'` injects the current date), comma-separated ID lists, complex query strings. Keep the prompt specific about the return format ('Return ONLY the ISO 8601 timestamp string'). Shape and generation types: `references/subblock-types.md` → WandConfig Pattern.

### Option lists: `selectorKey` or `options`, never a per-block fetcher

- **`selectorKey`, for every remote list.** Add it with the `add-selector` skill (manifest entry in `apps/sim/lib/selectors/manifest.ts`, attachment under `lib/selectors/server/`), then point the sub-block at the key. All remote selectors execute through `selectors.execute`; never add a client provider module or selector-only fetch route.
- **`options`, for everything else:** a static array, or a pure function of the block's own values for a list that narrows to a sibling's selection. No I/O, and never reach into the stores from a block definition: a fetcher that resolves its credential with `readSubBlockValue(blockId, ...)` works only on the canvas, and every other surface gets an empty list.
- Selector query keys contain no context values: credential IDs, raw secrets, unresolved references, or hashes of those.
- A sub-block that `dependsOn` a credential / knowledge-base / table selector must be reconfigurable at fork-sync time: a `selectorKey`, a canonical pair whose basic member is a selector, or a `short-input`/`long-input`. `bun run check:fork-dependent-coverage` fails otherwise, because a fork sync clears those fields on every push.

Examples and the credential-context rules: `references/subblock-types.md` → Option list examples.

## 4. Tools

Write operation ids and tool ids as **string literals** in the `operation` dropdown `options` and `tools.access`, never through constants (`id: SEARCH`, `access: [SEARCH]`): `scripts/generate-docs.ts` reads them from source with regexes and fails on an id it can't read (in `tools.access` only, a spread of a same-file `const` string array is resolved).

Prefer tool ids as the dropdown option ids, so the selector is `tool: (params) => params.operation` with no switch. Type coercions (`Number()`, `Boolean()`, `JSON.parse()`) go in `tools.config.params`:

```typescript
tools: {
  access: ['service_action'],
  config: {
    tool: () => 'service_action',
    params: (params) => ({
      id: params.resourceId,
      data: typeof params.data === 'string' ? JSON.parse(params.data) : params.data,
    }),
  },
}
```

Name each subBlock (or its `canonicalParamId`) exactly after the tool param it fills. A required `user-only` param that is only renamed in `tools.config.params` fails `check-block-registry`; remap only optional or `user-or-llm` params.

Blocks never create or call API routes. Every referenced tool must already be a registered `InternalToolConfig.operation` or an absolute external HTTP(S) `ToolConfig.request`; to change transport, use the `add-tools` skill, never a same-origin `/api/...` hop from the block. Every tool declares `effect`, and the block's catalog `effect` (and per-operation `operationEffects`) derives from them: fix a mislabelled tool with `add-tools` → Declaring the effect, never the block.

## 5. Outputs

Block outputs (`OutputFieldDefinition` in `packages/workflow-types/src/blocks.ts`) support `type` ('string', 'number', 'boolean', 'json', 'array', 'file', 'file[]', 'any'), `description`, an optional visibility `condition`, `hiddenFromDisplay`, `properties` (members of a `json` output), and `items` (element shape of an `array` output). `optional: true` is tool-output-only. Cover the key fields every tool returns.

An output only some operations return gets `condition: { field: 'operation', value: 'op' }` (or an array) so the tag dropdown offers it only there (`evaluateOutputCondition` in `lib/workflows/blocks/outputs.ts`). The condition must admit every operation whose tool returns that output, or `blocks.test.ts` → Output conditions fails. Copy `google_docs.ts`.

Declare known shapes with `properties` / `items` so downstream blocks see the fields; a bare `json` with the fields named in `description` is only for dynamic shapes:

```typescript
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
  items: { type: 'json', properties: { bucketKey: { type: 'string', description: 'Bucket key' } } },
},
```

## 6. Canvas sentences

Every block declares a one-line prose summary that replaces its card's field rows (`Post ⟨Ship it 🚀⟩ to ⟨#eng⟩`, where `⟨…⟩` are live value chips). Write one `byOperation` entry per operation dropdown option, or a single `default` when there is no operation dropdown. Read `apps/sim/blocks/AGENTS.md` → "Canvas sentences" before writing any. Two of its mistakes are invisible at runtime:

1. A clause naming only one member of a `canonicalParamId` pair drops the sentence for every advanced-mode user. List all members: `field: ['channelSelector', 'manualChannel']`.
2. A clause referencing a subblock whose `condition` excludes that operation can never render.

## 7. BlockMeta

Every block file exports a `{Service}BlockMeta` with **at least 7 templates** (copy `browser_use.ts` or `google_sheets.ts`):

```typescript
import type { BlockMeta } from '@/blocks/types'

export const {Service}BlockMeta = {
  tags: ['tag1', 'tag2'],                  // every applicable IntegrationTag (tags live here, not on the block)
  url: 'https://{service}.com',            // the service's verified homepage, not docs.sim.ai; omit only for first-party blocks
  templates: [
    {
      icon: {Service}Icon,
      title: '{Service} <use-case>',        // 2–5 words
      prompt: 'Build a workflow that...',   // 1–3 sentences: a concrete trigger, transformation, and output
      modules: ['agent', 'workflows'],      // 'agent' | 'workflows' | 'tables' | 'files' | 'scheduled' | 'knowledge-base'
      category: 'operations',              // 'operations' | 'marketing' | 'sales' | 'engineering' | 'productivity' | 'support' | 'popular'
      tags: ['automation'],
      alsoIntegrations: ['slack'],         // optional: other block ids the prompt references
      featured: true,                      // optional
    },
  ],
  skills: [                                // SuggestedSkill[]: 3–5 mainstream, 2–3 niche
    {
      name: 'summarize-thread',            // kebab-case, ≤64 chars, unique, verb-led
      description: 'One line: what it does and when to use it.',  // ≤1024 chars
      content: '# Summarize Thread\n\n...\n\n## Steps\n1. ...\n\n## Output\n...',
    },
  ],
} as const satisfies BlockMeta
```

`skills` are ready-to-add agent skills on the integration's detail page. Two hard rules:
- Ground every skill in operations the block exposes: cross-check its steps against `tools.access`.
- Source every skill from a real, popular use case found online (vendor use-case pages, official workflow docs, reputable "top automations for X" articles). Never invent one.

## 8. Icon requirement

If the icon isn't in `@/components/icons.tsx`, don't search for it yourself. Finish the block, then ask the user:

```
The block is complete, but I need an icon for {Service}.
Please provide the SVG and I'll convert it to a React component.

You can usually find this in the service's brand/press kit page, or copy it from their website.
```

A **monochrome** logo uses `fill='currentColor'`, never a hardcoded `#fff`/`#000000`: icons also render bare on a neutral page in light and dark mode, where a hardcoded mark disappears. Multi-color logos keep their fills. Verify with `bun run check:bare-icons`.

## 9. Register, triggers, versions

Add the import and an entry to both maps in `apps/sim/blocks/registry-maps.ts`, alphabetically:

```typescript
import { ServiceBlock, ServiceBlockMeta } from '@/blocks/blocks/{service}'

export const BLOCK_REGISTRY: Record<string, BlockConfig> = { /* ... */ service: ServiceBlock }
export const BLOCK_META_REGISTRY: Record<string, BlockMeta> = { /* ... */ service: ServiceBlockMeta }
```

- **Triggers:** if the service supports webhooks, set `triggers: { enabled: true, available: [...] }` and spread each `getTrigger(id).subBlocks` after the tool subBlocks (`references/examples.md` → Connecting Blocks with Triggers); create the triggers with `/add-trigger`. A complete four-operation OAuth block is in `references/examples.md` → Complete Example.
- **V2 block** (replaces a V1 that stays registered for existing workflows): V1 gets `name: 'Service (Legacy)'` (not for a credential-only successor's predecessor, where neither is renamed), `hideFromToolbar: true`, and `sunset: { status: 'legacy', replacedBy: 'service_v2' }`. `check-block-registry` fails a legacy block with no `replacedBy`, one whose target doesn't exist, or one whose target is itself sunset or still `preview`. Read `references/versioned-blocks.md` before writing a V2 block or `createVersionedToolSelector`.

## 10. Regenerate and validate

Commit the full output of every generator you run:

- Changed `sunset.replacedBy`: `bun run generate:block-successors` (commits `apps/sim/lib/permission-groups/block-successors.generated.ts`, which authorization reads), then `bun run check:block-successors`.
- New block type: `bun run generate:sdk-names` (commits `apps/sim/blocks/sdk-names/<type>.json` and `apps/sim/blocks/sdk-names.generated.ts`; names are add-only, and a merge conflict in the generated module is resolved by rerunning the generator). `check:sdk-names` fails CI until it runs.
- Added, edited, or removed a tool in the same change: `bun run generate:tool-metadata`. The UI reads tool outputs from the generated metadata, so a stale one disagrees with the block's outputs (`tool-registry-boundary` skill). A block alone needs no tool-metadata regeneration.
- Visible integration block: `bun run generate:docs` (review the diff), `bun run generate:deployment-config`, then `bun run check:audits` (includes `check:integration-catalog` and `check:docs`) and, after `git fetch origin staging`, `bun run apps/sim/scripts/check-block-registry.ts origin/staging`, which CI runs outside `check:audits`. What each check verifies: `validate-integration` skill → Regenerate Derived Artifacts.
- `bun run apps/sim/scripts/check-canvas-sentences.ts --block={service} --require-coverage` passes.

Then validate the block against every tool in `tools.access`:

1. Subblocks cover every required tool param, shown only for the operations that use it, with types that match (dropdown for enums, short-input for strings) and names that match the param (step 4).
2. Outputs cover each tool's key fields; any tool output still unknown is listed, not guessed.
3. `integrationType`, `BlockMeta.tags`, and `BlockMeta.url` are set; `BlockMeta` has ≥7 templates (each with `icon`, `title`, `prompt`, `modules`, `category`, `tags`) and sourced skills.
4. Every OAuth `serviceId` resolves to the right `OAUTH_CLIENT_CAPABILITIES` entry, new capability fields exist in `apps/sim/lib/core/config/env.ts`, and a service with service accounts matches `SERVICE_ACCOUNT_METADATA_BY_OAUTH_SERVICE_ID` (`packages/deployment-config/src/service-account-metadata.ts`).
5. If the icon is missing, you asked the user for the SVG.
