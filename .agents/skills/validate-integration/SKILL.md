---
name: validate-integration
description: Validate an existing Sim integration (tools, block, registrations, auth and deployment metadata, resolved-secret boundaries) against the service's API docs and Sim conventions, then fix what it finds. Use when auditing or reviewing an integration under `apps/sim/tools/{service}` and `apps/sim/blocks/blocks/{service}.ts`.
argument-hint: <service-name> [api-docs-url]
---

# Validate Integration Skill

1. Read every integration file (Step 1) and the official API docs (Step 2)
2. Cross-reference them against the Step 3–9 checklists
3. Report findings by severity (Step 10)
4. Fix every critical and warning, regenerate derived artifacts, and confirm the Validation Output

## Step 1: Gather All Files

Read every file; do not skip any:

```
apps/sim/tools/{service}/          # All tool files, types.ts, index.ts
apps/sim/blocks/blocks/{service}.ts # Block definition
apps/sim/tools/registry.ts          # Tool registry entries for this service
apps/sim/blocks/registry-maps.ts    # BLOCK_REGISTRY / BLOCK_META_REGISTRY entries
apps/sim/components/icons.tsx        # Icon definition
apps/sim/lib/auth/connectors/providers.ts # Better Auth connector providers (buildConnectorProviders)
apps/sim/lib/oauth/oauth.ts         # OAuth provider config: single source of truth for scopes
apps/sim/lib/oauth/utils.ts         # Scope utilities, SCOPE_DESCRIPTIONS for the modal UI
packages/deployment-config/src/env-capabilities.ts # OAUTH_CLIENT_CAPABILITIES
apps/sim/lib/core/config/env.ts     # Runtime env schema for capability fields
packages/sim-setup/src/capability-config.ts # CLI prompts derived from the capability (getOAuthClientSetupFields)
packages/deployment-config/src/integrations.json # Generated client-safe integration catalog
packages/deployment-config/src/service-account-providers.generated.ts # Generated provider-ID facts
packages/deployment-config/src/service-account-metadata.ts # Handwritten deployment policy
```

If the block, its triggers, or connector fields use a `selectorKey`, also apply the
`validate-selector` skill and read the key's entry in `apps/sim/lib/selectors/manifest.ts`, its
server attachment and provider listing primitive, and the shared context builder.

## Step 2: Pull API Documentation

The official docs are the source of truth for endpoint URLs, HTTP methods, auth headers, required
vs optional parameters, types and allowed values, response shapes and field names, pagination,
rate limits, and error formats.

**Hard rule: no guessed response schemas.** If the docs do not clearly show an endpoint's response
JSON, say so in the report instead of accepting the implementation's guess, even a defensive one:
no field names borrowed from nearby endpoints, no inferred nested paths. Require sample responses
from the user, live test credentials, or trimming the tool/block to documented fields.

## Step 3: Validate Tools

For every tool file:

### Tool ID and Naming
- [ ] ID is `snake_case` `{service}_{action}`; `name` is human-readable; `description` is a one-liner
- [ ] `version` is set (`'1.0.0'`, or `'2.0.0'` for V2)

### Effect
- [ ] Every tool declares `effect`, and the label matches the API docs, not the name (`add-tools` → Declaring the effect)
- [ ] Any `// tool-effect: <reason>` sits on a genuine verb/label exception, and `bun run check:tool-effects` passes
- [ ] A dry run (`sim workflows run <workflowId> --dry --input '{…}'` on a workflow using the block) lists every write operation in `sideEffects.stubbed` with the request the API docs expect, and every read runs for real (how to read it: `add-tools/references/dry-run.md`)
- [ ] A write's `dryRunOutput`, where it declares one, echoes only what its request determines, provider-assigned ids as `dryRunId(kind, n)`, and shares any param normalisation with the request builder through a named helper

### Params
- [ ] Every param sets `required: true` or `required: false` explicitly, matching the API
- [ ] Types match the API (`'string'`, `'number'`, `'boolean'`, `'json'`, `'file'`, `'file[]'`)
- [ ] Visibility: `'hidden'` only for OAuth access tokens and system-injected params; `'user-only'`
      for API keys, credentials, and account-specific IDs the user must provide; `'user-or-llm'`
      for everything else

### Request
- [ ] URL, path params, and HTTP method match the API exactly
- [ ] Auth header matches the docs (OAuth: `Authorization: Bearer ${params.accessToken}`)
- [ ] `Content-Type` set for POST/PUT/PATCH; body sends required fields and optional ones only when provided
- [ ] Each single ID path segment goes through `safeUrlPathSegment(params.id, 'id')` from `@/tools/url-path`; query values use `encodeURIComponent` or `URLSearchParams`

### Response / transformResponse
- [ ] Extracts the right fields from the response structure (`data.data` vs `data` vs `data.results`)
- [ ] Nullable fields use `?? null` (output marked `nullable: true`); optional arrays use `?? []`
- [ ] Checks for error conditions before accessing data, with meaningful messages
- [ ] No raw JSON dumps; every extracted field is backed by official docs or live-verified sample payloads

### Outputs
- [ ] Every output matches what the API returns: none the users would commonly need are missing, no phantom fields
- [ ] `optional: true` only on fields a response may omit
- [ ] Known `json` shapes declare `properties`; `array` outputs declare `items`

### Types, barrel, registry
- [ ] `types.ts` has a params and a response interface per tool (extending `ToolResponse`), optional params use `?`, field names match the API
- [ ] `index.ts` exports every tool and `export * from './types'`, with no orphaned exports
- [ ] Every tool is registered in `tools/registry.ts` under its exact ID, alphabetically

### Resolved-Secret Provenance and Model Input

For every request field, decide whether it is ordinary API input, model-visible text/structured
content, opaque model input, or a value persisted into Sim-owned durable storage (rules:
`add-tools/references/resolved-secrets.md`).

Model-input provenance is opt-in. Require official documentation or an unambiguous local execution
path proving that the exact field reaches an AI model. If the evidence is ambiguous, leave the
integration unchanged; natural-language, search, extraction, or "AI-powered" wording is not evidence.

- [ ] AI-consumed text/structured fields use `request.modelInput` with `mode: 'project'` and a minimal exact selector; nested/JSON-string adapters preserve shape through `applyProjected`
- [ ] Ordinary external URLs, domains, resource IDs, and control fields retain normal request semantics unless the exact field is proven model-visible; an AI-backed provider or later model processing of the referenced resource is not sufficient evidence
- [ ] Serialized content proven to be sent directly to an external model is selected by `request.modelInput`, projected before the existing formatter parses it, and has deterministic formatter behavior when a whole-value placeholder is invalid for the serialized grammar
- [ ] Actual inline/raw AI-consumed bytes owned by a registered in-process operation use `operation.modelInput` with `privateInputPaths` (or `mode: 'private-provenance'`), and the operation calls `validateOpaqueModelInputProvenance` before model egress; storage keys, paths, signed URLs, and ordinary remote URLs are not treated as byte provenance, while tracked stored bytes are authorized independently at the owning model-egress boundary
- [ ] Persisted workspace-file contents are checked with the shared provenance guard only when their bytes or decoded content cross into a model/tool-result boundary; ordinary file APIs remain unchanged. Unsupported secret-bearing file paths are rejected at `file_write`
- [ ] Sim-owned durable writes and internal execution handoffs that can enter workflows/models use field-scoped `operation.secretProvenance`; the owning operation validates the exact selection and scope, strips private metadata, and persists, imports, or propagates it at the owning boundary
- [ ] Private provenance is never attached to external URLs; registered in-process operations preserve it through `operation.modelInput` / `operation.secretProvenance`, while proven model-visible external fields use request projection and other external inputs remain unchanged
- [ ] No tool performs raw secret plaintext/source substitution or serializes plaintext provenance
- [ ] No `transformResponse` or tool-local helper blanket-sanitizes ordinary third-party results; only execution-scoped, activated Sim provenance is projected at shared model/log boundaries
- [ ] Private headers/envelopes are produced and stripped by the shared tool executor, never hand-rolled or returned as functional output
- [ ] Every added provenance hook has a concrete Sim `{{...}}` resolution path and a later persistence/model/log crossing; there is no generic handling for arbitrary filenames, metadata, provider results, or API payloads
- [ ] Diagnostic projection is applied only to values carrying execution-scoped provenance; ordinary provider responses, filenames, URLs, and errors are unchanged
- [ ] Tests cover named `{{NAME}}` projection, unproven identical public text, nested and serialized shape handling, unchanged ordinary external inputs, malformed/incomplete metadata, headerless legacy requests, metadata stripping, and durable legacy/stale/scope cases when applicable

A missing or bypassed model, durable, or internal-execution provenance boundary is **critical**. Do
not fix it with a tool-specific string replacer or by sanitizing every provider result; repair the
shared request, in-process operation, persistence, or re-entry boundary that owns the data.

## Step 4: Validate Block

### Block ↔ Tool Alignment

The most important check. For each tool in `tools.access`:
- [ ] The operation dropdown has an option that `tools.config.tool` maps to that tool ID
- [ ] Every required tool param (except `accessToken`) has a subBlock shown for that operation (correct `condition`) and marked required (or conditionally required)
- [ ] Every optional tool param has a subBlock, or is intentionally omitted
- [ ] Every subBlock `id` is unique (rules: `.claude/rules/sim-integrations.md`; the hosted-key `apiKey` pair is the one sanctioned cross-condition reuse)
- [ ] Each subBlock (or its `canonicalParamId`) is named exactly after the tool param it fills. A required `user-only` param renamed only in `tools.config.params` fails `bun run apps/sim/scripts/check-block-registry.ts origin/staging`; remap only optional or `user-or-llm` params

### SubBlocks
- [ ] The operation dropdown lists every operation in `tools.access`, with human-readable labels
- [ ] Condition arrays include every operation that uses the field (syntax: `add-block` → Conditions, dependsOn, required)
- [ ] `dependsOn` set where a field needs another value (selectors on the credential, cascading dropdowns)
- [ ] SubBlock types fit the param: enum → `dropdown` (default via `value: () => '...'` where sensible); text → `short-input` / `long-input`; boolean → `switch` (a Yes/No `dropdown` only when the tool needs a third "unset" state); credential → `oauth-input` with the right `serviceId`
- [ ] Every tool with a `credential`/`oauthCredential` param declares `oauth: { required: true, provider }` matching that `serviceId`, plus `credentialKind: 'service-account'` when only service accounts are supported
- [ ] In a new block or credential-only successor, a pasted key, token, or token + host comes from a saved token credential (add-integration → Token credentials), not an inline `password` field (legacy blocks keep theirs); a successor changes its legacy block only by `hideFromToolbar` and `sunset`, and its picker sits under the operation
- [ ] For a token-credential integration, every tool in `tools.access` declares the service's `tokenCredentialOAuth` policy, every param that decides the request host is mapped, and the stored domain is in the form the tools build URLs from (`check-block-registry.ts origin/staging` passes)
- [ ] A non-successor token block's tools declare `oauth: { required: true, provider, credentialKind: 'service-account' }` and pin every host or account param in `authoritativeParams`
- [ ] A keyless provider appears in every table in `lib/credentials/workload-identity/audiences.ts` and in `STORED_RECONNECT` (`lib/credentials/application/prepare-workload-identity.ts`), and the provider catalog shows `keyless` only when the deployment can sign tokens
- [ ] The `tokenCheckValidator` request uses the tools' host and auth, its normalizers refuse anything that could steer the host or path, and a fake key is rejected without a valid scoped key being refused
- [ ] Every `short-input`, `long-input`, `code`, and selector subBlock has a `placeholder`, password fields included (add-integration → Step 3)

### Advanced Mode and WandConfig
- [ ] Optional, rarely used fields are `mode: 'advanced'` (pagination tokens, time ranges, sort, max results, reply/threading settings, rarely used IDs, exclude filters); required and commonly filled fields are not
- [ ] Timestamps have `wandConfig` with `generationType: 'timestamp'`; comma-separated lists and complex filters/queries have a `wandConfig` prompt with format examples
- [ ] Every `wandConfig` prompt ends with an explicit `Return ONLY the <format>` instruction, and `wandConfig.placeholder` describes what to type

### Tools Config
- [ ] `tools.access` lists every tool ID the block can use
- [ ] `tools.config.tool` returns the correct tool ID for every operation value
- [ ] Type coercions are in `tools.config.params` (runs at execution), never `tools.config.tool` (runs at serialization, where coercion destroys `<Block.output>` references)
- [ ] `tools.config.params` converts numeric strings with `Number()`, toggles to booleans, and empty optional dropdown values to `undefined`

### Block Outputs
- [ ] Outputs cover the key fields of every tool, with correct types
- [ ] Known `json`/`array` shapes declare `properties`/`items` (`OutputFieldDefinition` in `packages/workflow-types/src/blocks.ts`); no opaque `json` described only as `'Response data'`; no `optional` (tool outputs only)
- [ ] Outputs only some operations return carry a `condition` that admits every operation whose tool returns them (`blocks.test.ts` → Output conditions)

### Block Metadata
- [ ] `type` is snake_case; `name`, `description`, `longDescription` are set
- [ ] `docsLink` is `'https://docs.sim.ai/integrations/{service}'`; `category` is `'tools'`; `bgColor` is the brand hex; `icon` comes from `@/components/icons`
- [ ] `authMode` matches the auth type (`add-integration/references/deployment-availability.md`)
- [ ] Block + meta registered alphabetically in `blocks/registry-maps.ts`

### BlockMeta
- [ ] `{Service}BlockMeta` is exported from the block file with at least 7 templates, each with `icon`, `title`, `prompt`, `modules`, `category`, and `tags`
- [ ] Prompts describe concrete use cases; `alsoIntegrations` is set on any template whose prompt references another service
- [ ] `skills` present (3–5 mainstream, 2–3 niche), each grounded in `tools.access`; flag any skill implying an unsupported action
- [ ] Each skill is real: web-search and confirm it maps to a popular use case attested online (vendor use-case pages, official docs, reputable "top automations" articles); rewrite or remove any you cannot source
- [ ] Each skill has a kebab-case `name` (≤64 chars, unique), a one-line `description`, and markdown `content` with `# Title` + `## Steps` + an output/guidance section

### Block Inputs
- [ ] `inputs` lists every param the block accepts, with types matching the subBlocks, keyed by canonical ID where `canonicalParamId` is used

### Dynamic Selectors
- [ ] Every remote `selectorKey` is classified in the browser-safe manifest and has exactly one server attachment
- [ ] The manifest allowlists the minimal active `dependsOn` context and matches list/search/detail, pagination, scope, and stale-time behavior
- [ ] Canonical basic/advanced and trigger/action modes project only their active values; exact `{{KEY}}` references remain unresolved in the browser
- [ ] Stored credentials are bound to the actor, workspace, and trusted provider/service
- [ ] Each attachment declares and enforces a `fixed`, `credential-bound`, or explicitly reviewed `user-controlled` destination policy
- [ ] Provider results are explicitly projected to safe option fields; secrets, tokens, credential IDs, context values, and raw upstream errors do not enter responses, logs, or query keys
- [ ] No selector provider module, provider fetch, or OAuth-token request runs in the browser, and no selector-only provider route remains

## Step 5: Validate OAuth Scopes (if OAuth service)

- [ ] Scopes defined in `lib/oauth/oauth.ts` under `OAUTH_PROVIDERS[provider].services[service].scopes`
- [ ] `lib/auth/connectors/providers.ts` uses `getCanonicalScopesForProvider(providerId)` and block `requiredScopes` uses `getScopesForService(serviceId)`; no hardcoded scope arrays anywhere
- [ ] Each scope has a description in `SCOPE_DESCRIPTIONS` (or `PROVIDER_SCOPE_DESCRIPTIONS` for a generic name) in `lib/oauth/utils.ts`
- [ ] No scope that no tool needs

## Step 6: Validate Deployment Availability (if OAuth service)

The deployment UI and setup CLI resolve the block's generated `oauthServiceId` through the shared
capability catalog. Two kinds of service need no capability
(`resolveOAuthIntegrationAvailability` in `packages/deployment-config/src/integration-availability.ts`):
one in `CREDENTIAL_CONFIGURED_OAUTH_SERVICE_IDS` (such as QuickBooks), and one with service-account
metadata and no `deploymentRequirement`.

- [ ] The visible integration block has exactly one distinct `oauth-input.serviceId`
- [ ] `resolveOAuthClientCapabilityId(serviceId)` returns the intended provider capability, and it exists in `OAUTH_CLIENT_CAPABILITIES` (shared Google/Microsoft service IDs resolve to their provider capability, not duplicates)
- [ ] Every field that capability lists exists in `apps/sim/lib/core/config/env.ts`, and the client ID field ends in `_CLIENT_ID` (the CLI asks for that one in the clear and hides the rest)
- [ ] Availability emits `npx sim-setup add integration <capabilityId>`
- [ ] If the canonical OAuth service declares `serviceAccountProviderId`, the generated `SERVICE_ACCOUNT_PROVIDER_BY_OAUTH_SERVICE_ID[serviceId]` has the same provider ID
- [ ] The service-account `deploymentRequirement` matches how that credential works: omitted for an independent path, `'oauth-client'` when it needs the OAuth client fields, `'preview-gated'` when a preview block controls it

A missing capability is **critical**: runtime availability throws rather than expose an unusable
integration.

## Step 7: Validate Pagination Consistency

- [ ] Pagination param names match the docs (`pagination_token` vs `next_token` vs `cursor`); endpoints with different names get separate subBlocks
- [ ] Pagination response fields (`nextToken`, `cursor`, …) are in tool outputs, and pagination subBlocks are `mode: 'advanced'`

## Step 8: Validate Memory Load Safety

If any tool lists, searches, exports, imports, downloads, uploads, paginates, batches, transforms
arrays, or reads file/HTTP bodies, apply the `memory-load-check` skill to the integration.

- [ ] List/search tools expose API limits and do not auto-fetch every page into memory
- [ ] Transform logic does not build unbounded arrays, maps, sets, or `Promise.all` fan-outs
- [ ] File and HTTP body reads use explicit byte caps or existing stream-limit helpers
- [ ] Internal file results reach `createInternalToolFileResult` / `createInternalToolFilesResult` before JSON serialization; external raw downloads explicitly use `request.responseType: 'binary'` and return a buffered `output.file`. Provider base64 JSON needs separate handling
- [ ] Transforms retain stored `UserFile` identity/access fields, and tests cover a >10 MiB file crossing executor admission without another upload. New file outputs contain references only, without inline content aliases; preserve legacy versions when removing existing inline fields
- [ ] Scan every file-producing path, including attachment fetches inside `transformResponse`, URL descriptors, export operations, and old/new block versions; checking download-named tools alone misses late reads that occur after the first response admission
- [ ] Late attachment reads share a per-call byte budget, bound actual streamed bytes independently of provider size metadata, and forward `ToolResponseContext.signal` through every fetch/read
- [ ] Both workflow and Copilot tests produce compact `UserFile` outputs; nested message attachment aliases reference the same stored files, with no duplicate upload or raw bytes left behind
- [ ] New output contracts omit redundant copies of file name, MIME type, size, URL, and success; retained provider metadata has a distinct purpose, and types match the stored-file runtime shape
- [ ] Large result payloads are summarized, paginated, referenced, or capped rather than raw-dumped
- [ ] Pagination and download tests cover caps, early stop behavior, or partial-result preservation when relevant

## Step 9: Validate Error Handling

- [ ] `transformResponse` checks for error conditions before accessing data
- [ ] HTTP error statuses are handled (`response.ok` or status codes) with meaningful messages, not a generic "failed"

## Step 10: Report and Fix

### Report Format

Group findings by severity, each with the file and what to change. Read
`references/report-format.md` for what belongs in each tier.

- **Critical**: runtime errors or incorrect behavior. A missing or bypassed model, durable, or
  internal-execution provenance boundary and a missing deployment capability are always critical.
- **Warning**: conventions followed incorrectly, or usability issues.
- **Suggestion**: minor improvements.

### Fix All Issues

After reporting, fix every critical and warning. Apply suggestions where they add no unnecessary
complexity.

### Regenerate Derived Artifacts

Editing a tool or block without regenerating fails CI. Before pushing:

```bash
bun run generate                     # every generate:<x> (tool metadata, docs, deployment config, …)
bun run check:integration-catalog    # registry ↔ committed deployment metadata drift
bun run check:docs                   # committed docs ↔ what the generator renders today
bun run check:deployment-config      # OAuth registry/catalog ↔ provider-ID fact drift
bun run check:audits                 # every audit CI enforces, check:canvas-sentences --require-coverage included
git fetch origin staging              # the block-registry check diffs against it
bun run apps/sim/scripts/check-block-registry.ts origin/staging  # block ↔ tool param coverage (not in check:audits)
```

Before regenerating, read `references/derived-artifacts.md`: which change needs which generator,
what each check catches, and why you diff the output but commit all of it (reverting catch-up
hunks fails `check:docs`).

The docs page must carry a `{/* MANUAL-CONTENT-START:intro */}` region at the top of the page. If
it is missing, write one from the template in add-integration → Step 8;
check an existing one against what the block ships (no removed or unshipped operations).

If an icon changed, `apps/sim/components/icons.tsx` is the source and `apps/docs/components/icons.tsx`
its generated mirror; they must end up byte-identical for that component.

### Validation Output

After fixing, confirm:
1. `bun run lint` passes with no fixes needed
2. TypeScript compiles clean for the files you touched (pre-existing unrelated errors in a worktree usually mean workspace packages resolve to the main checkout)
3. The integration's tests pass, and any test you added fails without its fix (revert it once and watch it go red)
4. Legacy persisted data keeps working, tracked invalid provenance fails closed, and ordinary third-party results are unchanged absent activated Sim provenance
5. Derived artifacts regenerated and their diffs reviewed; `bun run check:tool-metadata`, `bun run check:integration-catalog`, `bun run check:docs`, and `bun run apps/sim/scripts/check-block-registry.ts origin/staging` pass
6. For OAuth or service-account changes, `bun run check:deployment-config` and `bun run --cwd apps/sim test lib/integrations/availability.server.test.ts` pass
7. Re-read every modified file to verify the fixes
8. Any remaining unknown response schemas were reported to the user, not guessed
