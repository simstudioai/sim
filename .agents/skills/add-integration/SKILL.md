---
name: add-integration
description: Add a complete Sim integration from API docs, covering tools, block, icon, optional triggers, registrations, resolved-secret/model-input safety, and integration conventions. Use when introducing a new service under `apps/sim/tools`, `apps/sim/blocks`, and `apps/sim/triggers`.
argument-hint: <service-name> [api-docs-url]
---

# Add Integration Skill

## Overview

Adding an integration involves these steps in order:
1. **Research** - Read the service's API documentation
2. **Create Tools** - Build tool configurations for each API operation
3. **Create Block** - Build the block UI configuration
4. **Add Icon** - Add the service's brand icon
5. **Create Triggers** (optional) - If the service supports webhooks
6. **Register** - Register tools, block, and triggers in their registries
7. **Configure Deployment Availability** - Wire OAuth client and service-account metadata
8. **Generate and Validate the Catalog** - Regenerate docs/catalog artifacts and run drift checks

## Step 1: Research the API

Before writing any code:
1. Use Context7 to find official documentation: `mcp__context7__resolve-library-id`, then fetch with `mcp__context7__query-docs`
2. Or use WebFetch to read API docs directly
3. Identify:
   - Supported authentication grants, who owns the app, and which permissions each operation needs
   - Available operations (CRUD, search, etc.)
   - Required vs optional parameters
   - Response structures

### Choose the connection flow before building tools

Read the provider's current authentication documentation first. “OAuth” describes a protocol;
it does not imply a browser redirect or a deployment-wide client ID and secret. Compare the
supported paths and choose the simplest supported setup for the intended user:

| Provider method | Sim connection pattern | Verify in the provider docs |
| --- | --- | --- |
| Authorization code | Shared OAuth app and consent flow | Partner approval, redirect URIs, tenant consent, scopes, refresh-token rotation |
| Customer-owned client credentials | Saved `service_account` credential with a client ID and secret | Internal-app eligibility, grant activation, scope syntax, token lifetime and revocation behavior |
| API token or personal access token | Saved token service account when reusable connections are useful | Token permissions, identity verification, expiry and rotation |
| Private key, certificate, or service-account JSON | Existing key-based service-account framework | Signing algorithm, audience, subject, tenant binding and key rotation |
| Cloud workload identity (AWS role, Databricks/Snowflake/Entra/GCP federation) | Keyless saved credential: Sim signs a short-lived OIDC token the customer's cloud trusts. Add the provider to every table in `lib/credentials/workload-identity/audiences.ts` (`WORKLOAD_IDENTITY_PROVIDERS`, its service-account provider ID map, `WORKLOAD_IDENTITY_KEYLESS_CONFIGS`, `WORKLOAD_IDENTITY_AUDIENCES`) and to `MIXED_MODE_PROVIDERS` in `lib/credentials/application/prepare-workload-identity.ts` | Issuer and audience the provider accepts, how the trust pins the subject, token lifetime |

When the service supports anything beyond a pasted token, when pairing a saved credential with a
resource selector, or when changing auth on an existing integration, read
`references/connection-flows.md` first. It covers keyless (workload identity) setup, customer-owned
client credentials, the credential lifecycle (concurrent workers, expiry, rotation, token
invalidation on re-mint), permission choices, pairing the `oauth-input` picker with resource
selectors, and migrating auth on an existing integration.

### Token credentials (API key, personal access token, token + host)

A service authenticated by a pasted key or token takes it through a saved token credential, never an
inline `password` field, so one shared, verified credential serves every block. Wire it by the
service id:

1. `apps/sim/lib/credentials/token-service-accounts/descriptors.ts`: a provider id and descriptor.
   Fields are `apiToken`, plus `domain` for a host, instance URL, or region and
   `providerWorkspaceId` for an account or org id; every listed field is required. Set `url: true`
   on a `domain` that is a URL whose scheme or path matters, so the connect form sends it as typed.
2. `validators/token-checks.ts`: one `tokenCheckValidator` declaration (register it in
   `server.ts`). Make one cheap, documented read on the tools' own host with the tools' own auth,
   reusing their header and URL builders. `domain` and `workspaceId` normalize to exactly the form
   the tools build URLs from and throw for anything that could steer the host or path
   (`normalizeHttpBaseUrl`, `allowedDomain`, `refuseUnsafeTypedUrl`); the normalized domain is what
   the credential stores. Set `egress` when the user chooses the host. Add `forbiddenMeansScoped`,
   `rejectsKey`, or `provesKey` only for documented replies (probe a fake key to see how a bad one
   answers), and `errorBodyEchoesToken` when an error body echoes the token.
3. `apps/sim/lib/oauth/oauth.ts` and `types.ts`: the service entry (`authType: 'service_account'`,
   `serviceAccountProviderId`).
4. The tools' credential policy. A NEW integration's tools take a hidden `accessToken` and declare
   `oauth: { required: true, provider: '<service>', credentialKind: 'service-account' }`, pinning
   any host or account param with `authoritativeParams` (Flow's and Snowflake's tools are the
   pattern). `tokenCredentialOAuth('<service>', { <toolParam>: 'accessToken' | 'domain' |
   'providerWorkspaceId' })` in `apps/sim/tools/shared/saved-credentials.ts`, listed in
   `SAVED_CREDENTIAL_OAUTH`, is for existing tools that already take the token inline (successors).
   Either way, the executor overwrites mapped and pinned params after authorizing the credential,
   and `check-block-registry` probes the real URL builders of every block with a saved-credential
   picker and fails on a host-steering param left unmapped or unpinned.
5. A credential-only block (including a successor) uses `authMode: AuthMode.OAuth`, so the
   generated catalog maps the service; a token-only block that keeps `AuthMode.ApiKey`, as Coda
   does, is mapped from its picker's `serviceId` once `bun run generate:docs` runs (Step 8). The credential picker
   sits directly under the operation dropdown (`add-block` → OAuth/Credentials). A new block
   writes the picker inline, as Higgsfield does: `{ id: 'credential', type: 'oauth-input', serviceId,
   credentialKind: 'service-account', canonicalParamId: 'oauthCredential', mode: 'basic',
   required: true }`, plus a `manualCredential` `short-input` with the same `canonicalParamId` in
   `mode: 'advanced'`. An existing block that already takes the secret inline is never edited in
   place: add a credential-only successor (`add-block` → Credential-only successor).

Then run `bun run generate` (every generated artifact, docs included) and
`check-block-registry.ts origin/staging`. This pattern does not fit
hosted-key tools, model-provider keys, two-secret or username/password logins, or a host chosen
per call.

### Hard Rule: No Guessed Response Schemas

If the official docs do not clearly show the response JSON shape for an endpoint, stop and tell the user exactly which outputs are unknown. A guessed shape compiles, passes review, and returns `null`s or crashes in production.

Do not guess response field names, infer nested JSON paths from related endpoints, invent output properties just because they seem likely, or implement `transformResponse` against unverified payload shapes.

If response schemas are missing or incomplete, do one of the following before proceeding:
1. Ask the user for sample responses
2. Ask the user for test credentials so you can verify the live payload
3. Reduce the scope to only endpoints whose response shapes are documented
4. Leave the tool unimplemented and explicitly report why

## Step 2: Create Tools

### Files

Tools live in `apps/sim/tools/{service}/`: an `index.ts` barrel, a `types.ts`, and one `{action}.ts` per operation (layout and the `types.ts` template in `add-tools` → Directory Structure and `add-tools` → Types File Pattern). Params take `accessToken` for OAuth and saved-credential services, `apiKey` for inline API key services.

### Key Patterns

Choose the tool boundary before writing the declaration:

- Use `InternalToolConfig.operation` for same-process Sim/provider work. Put the handler under
  `apps/sim/lib/internal/{service}/execute-tool.ts` and register every ID in
  `apps/sim/lib/internal/tool-operations/registry.server.ts`.
- Use `ToolConfig.request` only for an absolute external HTTP(S) provider endpoint.

Never point a tool at `/api/...`, construct an absolute URL back to Sim, declare
`request.internal`, add a `directExecution` property (it fails `bun run check:tool-request-boundary`), or add an API route merely to reuse code, normalize files, or authorize
resources. A real external/browser route and an in-process tool may share the same operation, but
neither calls the other. Follow the full transport and handler rules in the `add-tools` skill.

Every tool declares `effect: 'read' | 'write'`, classified from the API docs you researched in Step 1
by the rules in `add-tools` → Declaring the effect. `bun run check:tool-effects` checks only that the
label agrees with the HTTP method (or carries a `// tool-effect:` reason); classifying POST and
in-process operations is on you.

Declare one response interface per tool, imported by that tool's `ToolConfig<Params, Response>` (or `InternalToolConfig` for in-process work). Never add an umbrella `{Service}Response` union: nothing imports it.

**Tool file pattern:** an external provider API uses `ToolConfig` with `request` (absolute `https://` URL, headers, body, `transformResponse`); same-process Sim work uses `InternalToolConfig` with `operation`. Both full templates, param visibility rules, and output typing live in the `add-tools` skill (`.agents/skills/add-tools/SKILL.md` and its `references/`) — read it before writing the first tool.

### Critical Rules
- `visibility: 'hidden'` for OAuth tokens
- `visibility: 'user-only'` for API keys and user credentials
- `visibility: 'user-or-llm'` for operation parameters
- Always use `?? null` for nullable API response fields, and mark those outputs `nullable: true`
- Always use `?? []` for optional array fields
- Set `optional: true` for outputs the response may omit entirely
- Never output raw JSON dumps - extract meaningful fields
- When using `type: 'json'` and you know the object shape, define `properties` with the inner fields so downstream consumers know the structure. Only use bare `type: 'json'` when the shape is truly dynamic

### Resolved Secrets at Model and Persistence Boundaries

Classify every request field (ordinary provider input / AI-consumed text / opaque model bytes /
Sim-durable storage) before implementing the tool and apply the shared projection or provenance
mechanism only where a concrete Sim `{{...}}` resolution path reaches a later model or log boundary.
Full rules and the required tests are in `.agents/skills/add-tools/references/resolved-secrets.md`
(summary in add-tools → "Resolved Secrets and Provenance Boundaries").

## Step 3: Create Block

### File Location
`apps/sim/blocks/blocks/{service}.ts`

Follow `.agents/skills/add-block/SKILL.md` for the block structure, subBlock types,
`condition`/`dependsOn`/`required`/`mode` syntax, outputs, `canvasPresentation` sentences, and the
`{Service}BlockMeta` export (minimum 7 templates, plus `url` and `skills`). Every block declares
`canvasPresentation`; `bun run apps/sim/scripts/check-canvas-sentences.ts --block={service}` must
pass (CI runs `check:canvas-sentences --require-coverage`).

Three rules that are easy to get wrong when copying from existing blocks:

- Every remote `selectorKey` must use the unified server selector path. Apply the `add-selector` skill:
  add browser-safe metadata to `apps/sim/lib/selectors/manifest.ts`, reuse or extract a server-only
  provider listing primitive, and add a credential- and destination-bound server attachment. Do not
  add a client provider fetcher, a provider-specific query key, browser token acquisition, or a
  selector-only API route. The shared context builder sends only active `dependsOn` values and
  preserves exact `{{KEY}}` environment references for server-side resolution.
- Basic/advanced pairs use a `canonicalParamId`; its constraints are in
  `.claude/rules/sim-integrations.md` and the `add-block` skill → canonicalParamId Pattern.
- Every text-entry subBlock (`short-input`, `long-input`, `code`) and every selector declares a
  `placeholder`; an empty box tells the user nothing. Secrets read `Enter your {thing}` (e.g.
  `Enter your API key`), free text names what to type (`Enter branch name`), and formatted values
  show the shape (`2023-01-01T00:00:00Z`, `1 to 1000`). An optional field with a server-side default
  names that default (`Defaults to the database region`). Dropdowns, switches, and `oauth-input` do
  not need one.

## Step 4: Add Icon

### File Location
`apps/sim/components/icons.tsx`

### Pattern
```typescript
export function {Service}Icon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* SVG paths from user-provided SVG */}
    </svg>
  )
}
```

### Getting Icons
**Do not search for icons yourself.** At the end of implementation, ask the user to paste the service's SVG (usually on its brand/press kit page).

Once the user provides the SVG:
1. Extract the SVG paths/content
2. Create a React component that spreads props
3. Ensure viewBox is preserved from the original SVG

### Theme-safety (bare rendering) — REQUIRED

The icon renders inside its colored `bgColor` tile and also bare (no tile) on a neutral page, e.g. the
home **Suggested actions** list, in light and dark mode. A monochrome logo that hardcodes a near-white
or near-black fill disappears bare on the matching background.

- **Monochrome logos** (a single white or black mark): draw the shape with `fill='currentColor'`, not
  `fill='#fff'` / `fill='#000000'`. It then inherits white inside dark tiles, near-black inside light
  tiles (via `getTileIconColorClass`), and the theme-aware `var(--text-icon)` bare. Do not set
  `iconColor` for these.
- **Multi-color brand logos** (their own vivid fills): keep the hardcoded fills; they read on any
  background. Only set `iconColor` (a vivid brand hex, never a near-black/near-white tile color) if the
  bare icon should adopt a brand tint.
- A large white shape with a tiny vivid accent (the body is white negative space) still vanishes
  bare: convert the body to `currentColor`.

Verify with `bun run check:bare-icons` (also runs in CI). It flags purely monochrome hazards; for
partial-accent logos, eyeball the suggested-actions list in both light and dark mode.

## Step 5: Create Triggers (Optional)

If the service supports webhooks or needs polling, follow `.agents/skills/add-trigger/SKILL.md`
(directory layout, `buildTriggerSubBlocks`, provider handler, polling handler); then wire
`triggers.enabled` / `triggers.available` into the block and spread each trigger's
`getTrigger(id).subBlocks` after the tool subBlocks.

## Step 6: Register Everything

### Tools Registry (`apps/sim/tools/registry.ts`)

Add the import and each tool entry alphabetically:

```typescript
import { {service}Action1Tool, {service}Action2Tool } from '@/tools/{service}'

export const tools: Record<string, ExecutableToolConfig> = {
  // ... existing tools ...
  {service}_action1: {service}Action1Tool,
  {service}_action2: {service}Action2Tool,
}
```

Then run `bun run generate:tool-metadata` and commit the regenerated artifacts.
Client code reads `params`/`outputs` from these artifacts rather than importing
the registry, so a tool you add, change or remove is invisible to the UI until they are regenerated,
and CI fails on stale ones. See `.agents/skills/tool-registry-boundary/SKILL.md`.

### Block Registry (`apps/sim/blocks/registry-maps.ts`)

The data maps (`BLOCK_REGISTRY` + `BLOCK_META_REGISTRY`) live in `registry-maps.ts`; `registry.ts` holds only the accessor functions. Add the import and an entry to each map alphabetically:

```typescript
// Add import (alphabetically)
import { {Service}Block, {Service}BlockMeta } from '@/blocks/blocks/{service}'

// Add to the config map (alphabetically)
export const BLOCK_REGISTRY: Record<string, BlockConfig> = {
  // ... existing blocks ...
  {service}: {Service}Block,
}

// Add to the catalog-meta map (alphabetically)
export const BLOCK_META_REGISTRY: Record<string, BlockMeta> = {
  // ... existing metas ...
  {service}: {Service}BlockMeta,
}
```

Then run `bun run generate:sdk-names` and commit the new `apps/sim/blocks/sdk-names/<type>.json` and the regenerated `apps/sim/blocks/sdk-names.generated.ts` (names are add-only: never edit or delete an existing entry; on a merge conflict in the generated module, rerun the generator), so workflow source gets a typed builder for the new block (`check:sdk-names` fails CI until it runs).

### Trigger Registry (`apps/sim/triggers/registry.ts`) - If triggers exist

Import the triggers from `@/triggers/{service}` and add each to `TRIGGER_REGISTRY`, both alphabetically (template in `add-trigger` → Step 3: Register and Wire).

## Step 7: Configure Deployment Availability

Do this for every integration that uses the shared credential picker. Before setting the block's
`authMode` or `oauth-input.serviceId`, or adding OAuth scopes, read `references/deployment-availability.md`:
it covers `authMode` per auth type (token-only blocks may keep `AuthMode.ApiKey`), `OAUTH_CLIENT_CAPABILITIES` and `OAUTH_CLIENT_SETUP_FIELDS` for browser OAuth, every file a new browser OAuth provider touches (type unions, v2 provider list, refresh case, Better Auth connector and its `getUserInfo`),
`service-account-metadata.ts` `deploymentRequirement`, and the centralized scope system
(`getCanonicalScopesForProvider`, `getScopesForService`). Never add a permissive fallback for
missing capability metadata, and never hardcode scope arrays.

## Step 8: Generate and Validate the Catalog

Run `bun run generate:tool-metadata`, `bun run generate:docs`,
`bun run generate:deployment-config`, then `bun run check:audits` (see the `validate-integration`
skill → Regenerate Derived Artifacts for the full list and what each check verifies).

The docs generator creates `apps/docs/content/docs/integrations/{service}.mdx` — one page per service carrying the block's Actions and, if it has one, its Triggers section. Never hand-edit generated pages; the only editable region is the `{/* MANUAL-CONTENT */}` block (see `scripts/README.md`).

Every generated integration page carries a hand-written intro directly under `<BlockInfoCard />`. The
generator preserves it across regenerations, so write it once after the first generate:

```mdx
{/* MANUAL-CONTENT-START:intro */}
[{Service}](https://service.com/) is {one sentence on what the service is}.

With the {Service} block, you can:

- **{Capability}**: {what the operations in this group do}
- **{Capability}**: {...}

{How to connect: which credential to create and where, if it is not OAuth.}

In Sim, the {Service} block lets your agents {concrete workflow uses}.
{/* MANUAL-CONTENT-END */}
```

Group the bullets by what the user gets done, not one bullet per tool. Only describe operations the
block actually ships. Follow `.claude/rules/constitution.md` for voice. Re-run
`bun run generate:docs` afterwards and confirm the section survived unchanged.

The docs generator refreshes `packages/deployment-config/src/integrations.json`, and the deployment
config generator projects service-account provider IDs from that catalog plus the canonical OAuth
registry. The checks compare both committed projections with their sources. Review the generated
diff and keep only intentional changes.

## V2 Integration Pattern

Before creating V2 versions of an integration (API-aligned outputs) or sunsetting a V1 block, read `references/versioned-blocks.md`. A legacy V1 block needs `sunset: { status: 'legacy', replacedBy: '{service}_v2' }`, and `replacedBy` may only be added once the target is GA.

## Complete Checklist

### Tools
- [ ] Created `tools/{service}/` directory
- [ ] Created `types.ts` with all interfaces
- [ ] Created tool file for each operation
- [ ] Chose exactly one boundary per tool: registered `InternalToolConfig.operation` or absolute
      external HTTP(S) `ToolConfig.request`
- [ ] No tool points to `/api/...`, constructs a URL back to Sim, declares `request.internal` or a
      `directExecution` property (fails `bun run check:tool-request-boundary`), or has an HTTP fallback for an in-process operation
- [ ] All params have correct visibility
- [ ] Every tool declares `effect` from its documented semantics; `bun run check:tool-effects` passes
- [ ] All nullable fields use `?? null`
- [ ] `T | null` outputs have `nullable: true`; only fields the response may omit have `optional: true`
- [ ] Created `index.ts` barrel export
- [ ] Registered all tools in `tools/registry.ts`
- [ ] Ran `bun run generate:tool-metadata` and committed the regenerated artifacts
- [ ] Classified every model-visible, opaque, Sim-durable, and internal-execution request field
- [ ] Added shared model-input projection or private provenance only where required; ordinary
      external resource locators and control inputs retain their request semantics
- [ ] Confirmed ordinary third-party tool results are not generically sanitized
- [ ] Added provenance compatibility and fail-closed boundary tests where applicable
- [ ] `bun run check:tool-request-boundary` passes
- [ ] Internal-operation registry completeness test passes for every operation-backed tool

### Block
- [ ] Created `blocks/blocks/{service}.ts`
- [ ] Set `integrationType` to the correct `IntegrationType` enum value
- [ ] `{Service}BlockMeta.tags` lists every applicable `IntegrationTag` (tags live on the meta, not the block)
- [ ] Defined operation dropdown with all operations
- [ ] Added the saved-credential picker with the supported `credentialKind`; browser OAuth scopes
      use `getScopesForService('{service}')`, while variable service-account permissions stay on the credential
- [ ] Added conditional fields per operation
- [ ] Every `short-input`, `long-input`, `code`, and selector subBlock has a `placeholder`
- [ ] Set up dependsOn for cascading selectors
- [ ] Every remote `selectorKey` exists in the shared manifest and has one server attachment with
      trusted credential provider binding and a fixed, credential-bound, or explicitly reviewed
      user-controlled destination policy
- [ ] No selector provider logic, credential resolution, or provider route call runs in the browser
- [ ] Configured tools.access with all tool IDs
- [ ] Configured tools.config.tool selector
- [ ] Defined outputs matching tool outputs
- [ ] Registered block + meta in `blocks/registry-maps.ts` (`BLOCK_REGISTRY` / `BLOCK_META_REGISTRY`)
- [ ] If triggers: set `triggers.enabled` and `triggers.available`
- [ ] If triggers: spread trigger subBlocks with `getTrigger()`
- [ ] Exported `{Service}BlockMeta` with at least 7 templates
- [ ] `canvasPresentation.sentences` covers every operation; `bun run apps/sim/scripts/check-canvas-sentences.ts --block={service}` passes
- [ ] `{Service}BlockMeta` also sets `url` (verified external homepage) and `skills` (grounded in `tools.access`, sourced from real use cases) — see add-block → BlockMeta

### Authentication and saved credentials
- [ ] Compared documented authorization code, client credentials, token, and key-based methods
- [ ] Chosen app ownership and approval requirements match the intended user
- [ ] Saved credential picker, tools, and resource selectors share the same provider/region binding
- [ ] Connect verification, expiry, concurrent workers, secret rotation, and scope changes are sound
- [ ] Existing usage and the migration/removal decision are established; any required compatibility is verified through serialization and execution
- [ ] New connection and reconnect flows verified in the running UI

### Browser OAuth and deployment availability
- [ ] If the block supports browser OAuth or uses the saved-credential picker: completed the checklist at the end of `references/deployment-availability.md`

### Icon
- [ ] Asked user to provide SVG
- [ ] Added icon to `components/icons.tsx`
- [ ] Icon spreads props correctly
- [ ] Monochrome marks use `fill='currentColor'` (not hardcoded white/black) so the icon renders bare in light AND dark mode — verified with `bun run check:bare-icons`

### Triggers (if service supports webhooks)
- [ ] Created `triggers/{service}/` directory
- [ ] Created `utils.ts` with options, instructions, and extra fields helpers
- [ ] Primary trigger uses `includeDropdown: true`
- [ ] Secondary triggers do NOT have `includeDropdown`
- [ ] All triggers use `buildTriggerSubBlocks` helper
- [ ] Created `index.ts` barrel export
- [ ] Registered all triggers in `triggers/registry.ts`

### Docs and deployment metadata
- [ ] Ran `bun run generate:docs`
- [ ] Ran `bun run generate:deployment-config` for OAuth or service-account changes
- [ ] Verified docs file created
- [ ] Wrote the `{/* MANUAL-CONTENT-START:intro */}` section under `<BlockInfoCard />` and confirmed it survives a regenerate
- [ ] Reviewed and committed the generated `packages/deployment-config/src/integrations.json` change
- [ ] `bun run check:integration-catalog` passes
- [ ] `bun run check:docs` passes — CI fails on stale generated docs, so commit the full generator
      output, including catch-up regeneration for pages another PR left stale (never revert it as
      "unrelated drift")
- [ ] `bun run check:deployment-config` passes

### Final Validation (Required)
- [ ] Read every tool file and cross-referenced inputs/outputs against the API docs
- [ ] Verified block subBlocks cover all required tool params with correct conditions
- [ ] Verified block outputs match what the tools actually return
- [ ] Verified `tools.config.params` correctly maps and coerces all param types
- [ ] Verified every tool output and `transformResponse` path against documented or live-verified JSON responses
- [ ] If any response schema remained unknown, explicitly told the user instead of guessing
- [ ] Ran the block in a workflow with `sim workflows run <workflowId> --dry`: each write is in `sideEffects.stubbed` (at most 50 entries; the rest are counted in `sideEffects.omitted.stubbed`) with the documented request where `request` is not `null` (null: the run could not vouch it was free of secrets, or could not build it once they were masked), and each read ran for real; a write absent from `stubbed` counts only if its block ran (not on an untaken branch or `--mock`ed) (send one write for real only with `--allow <block>` against a test resource)
- [ ] `{Service}BlockMeta` exported with at least 7 templates, each having `icon`, `title`, `prompt`, `modules`, `category`, and `tags`

## File Handling

When the integration uploads or downloads files, read `references/file-handling.md` before writing the tool. File work runs in a registered in-process operation, never an internal API route; downloads return `file` outputs (or `createInternalToolFileResult`), never base64 JSON.

## Block Input Conventions

Optional fields that are rarely used (optional list filters such as status or assignee, pagination tokens, time range filters, sort order, max results, reply settings) go in `mode: 'advanced'` so they don't clutter the basic UI. Fields that are hard to fill out manually get `wandConfig`: `generationType: 'timestamp'` for timestamps (injects the current date), `generationType: 'json-object'` for JSON arrays, and a descriptive prompt stating the expected format for complex queries (e.g. `'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.'`). Examples are in `add-block` → WandConfig and Advanced Mode for Optional Fields (code in `add-block/references/subblock-types.md`).

## Common Gotchas

1. **OAuth serviceId must match** - The `serviceId` in oauth-input must match the OAuth provider configuration
2. **DependsOn clears options** - When an active dependency changes, the shared selector facade
   refetches with an opaque query revision; dependency values and references never enter query keys
3. **Never pass Buffer directly to fetch** - Convert to `new Uint8Array(buffer)` for TypeScript compatibility
4. **Legacy `fileContent` params** - Only an existing tool that already accepted base64 `fileContent` keeps that hidden param; new tools take `file` only
