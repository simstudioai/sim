---
name: add-integration
description: Add a complete Sim integration (tools, block, icon, optional triggers, registrations, docs and deployment catalog) from a service's API docs. Use when introducing a new service under `apps/sim/tools`, `apps/sim/blocks`, and `apps/sim/triggers`.
argument-hint: <service-name> [api-docs-url]
---

# Add Integration Skill

This skill orders the work and owns the integration-wide pieces (auth choice, registration, icon,
catalog). The detail for each part lives in its own skill: `add-tools`, `add-block`, `add-trigger`.
Read each before its step.

Steps, in order:

1. **Research** the API and choose the connection flow
2. **Tools** (`add-tools`)
3. **Block** (`add-block`)
4. **Icon**
5. **Triggers**, optional (`add-trigger`)
6. **Register** tools, block, and triggers
7. **Deployment availability** for the credential picker
8. **Generate and validate** docs and catalog

## Step 1: Research the API

Read the official docs (Context7 `resolve-library-id` → `query-docs`, or WebFetch). Identify the
supported authentication grants, who owns the app, and the permissions each operation needs; the
operations; required vs optional parameters; and response structures.

### Hard rule: no guessed response schemas

If the docs do not clearly show an endpoint's response JSON, stop and tell the user which outputs
are unknown. A guessed shape compiles, passes review, and returns `null`s or crashes in production.
Then either get sample responses or test credentials from the user, reduce scope to documented
endpoints, or leave the tool unimplemented and report why.

### Choose the connection flow before building tools

"OAuth" names a protocol; it does not imply a browser redirect or a deployment-wide client ID and
secret. Compare the provider's supported paths and choose the simplest one for the intended user:

| Provider method | Sim connection pattern | Verify in the provider docs |
| --- | --- | --- |
| Authorization code | Shared OAuth app and consent flow | Partner approval, redirect URIs, tenant consent, scopes, refresh-token rotation |
| Customer-owned client credentials | Saved `service_account` credential with a client ID and secret | Internal-app eligibility, grant activation, scope syntax, token lifetime and revocation behavior |
| API token or personal access token | Saved token service account (below) | Token permissions, identity verification, expiry and rotation |
| Private key, certificate, or service-account JSON | Existing key-based service-account framework | Signing algorithm, audience, subject, tenant binding and key rotation |
| Cloud workload identity (AWS role, Databricks/Snowflake/Entra/GCP federation) | Keyless saved credential: Sim signs a short-lived OIDC token the customer's cloud trusts. Add the provider to every table in `lib/credentials/workload-identity/audiences.ts` and to `STORED_RECONNECT` in `lib/credentials/application/prepare-workload-identity.ts` | Issuer and audience the provider accepts, how the trust pins the subject, token lifetime |

When the service supports anything beyond a pasted token, when pairing a saved credential with a
resource selector, or when changing auth on an existing integration, read
`references/connection-flows.md` first (keyless setup, client credentials, credential lifecycle,
permission choices, picker + selector pairing, auth migration).

### Token credentials (API key, personal access token, token + host)

A pasted key or token goes through a saved token credential, never an inline `password` field, so
one verified credential serves every block. Wire it by the service id:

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
4. The tools' credential policy. A new integration's tools take a hidden `accessToken` and declare
   `oauth: { required: true, provider: '<service>', credentialKind: 'service-account' }`, pinning
   any host or account param with `authoritativeParams` (Flow's and Snowflake's tools are the
   pattern). `tokenCredentialOAuth('<service>', { <toolParam>: 'accessToken' | 'domain' |
   'providerWorkspaceId' })` in `apps/sim/tools/shared/saved-credentials.ts`, listed in
   `SAVED_CREDENTIAL_OAUTH`, is for existing tools that already take the token inline (successors).
   Either way, the executor overwrites mapped and pinned params after authorizing the credential,
   and `check-block-registry` probes the real URL builders of every block with a saved-credential
   picker and fails on a host-steering param left unmapped or unpinned.
5. A credential-only block (including a successor) uses `authMode: AuthMode.OAuth`; a token-only
   block that keeps `AuthMode.ApiKey`, as Coda does, is mapped from its picker's `serviceId` once
   `bun run generate:docs` runs. A new block writes the picker inline directly under the operation
   dropdown, as Higgsfield does: `{ id: 'credential', type: 'oauth-input', serviceId,
   credentialKind: 'service-account', canonicalParamId: 'oauthCredential', mode: 'basic',
   required: true }`, plus a `manualCredential` `short-input` with the same `canonicalParamId` in
   `mode: 'advanced'`. An existing block that takes the secret inline is never edited in place: add
   a credential-only successor (`add-block` → Credential-only successor).

This pattern does not fit hosted-key tools (`add-hosted-key`), model-provider keys, two-secret or
username/password logins, or a host chosen per call.

## Step 2: Create Tools

Follow the `add-tools` skill. Tools live in `apps/sim/tools/{service}/` (`index.ts` barrel,
`types.ts`, one `{action}.ts` per operation). Integration-level decisions to settle first:

- **Boundary**: same-process Sim work uses `InternalToolConfig.operation` (handler in
  `apps/sim/lib/internal/{service}/execute-tool.ts`, every ID registered in
  `apps/sim/lib/internal/tool-operations/registry.server.ts`); an external provider uses
  `ToolConfig.request` with an absolute `https://` URL. Never point a tool at `/api/...`, build a
  URL back to Sim, declare `request.internal` or `directExecution`
  (`bun run check:tool-request-boundary`), or add an API route to reuse code.
- **Effect**: every tool declares `effect: 'read' | 'write'` from the docs you researched
  (`add-tools` → Declaring the effect; `bun run check:tool-effects`).
- **Types**: one response interface per tool, imported by its config; no umbrella
  `{Service}Response` union.
- **Resolved secrets**: classify every request field before implementing
  (`add-tools/references/resolved-secrets.md`).
- **Files**: if the integration uploads or downloads files, read `references/file-handling.md`.
  File work runs in a registered in-process operation, never an internal API route; downloads
  return `file` outputs (or `createInternalToolFileResult`), never base64 JSON.

## Step 3: Create Block

Follow the `add-block` skill for `apps/sim/blocks/blocks/{service}.ts`: subBlocks, conditions,
modes, outputs, `canvasPresentation` (`bun run apps/sim/scripts/check-canvas-sentences.ts
--block={service} --require-coverage` must pass), and the `{Service}BlockMeta` export (at least 7 templates, plus
`url` and `skills`). Rules easy to miss when copying an existing block:

- Every remote `selectorKey` goes through the unified server selector path (`add-selector`): no
  client provider fetcher, provider-specific query key, browser token acquisition, or
  selector-only API route.
- Basic/advanced pairs use a `canonicalParamId` (constraints in `.claude/rules/sim-integrations.md`).
- Every text-entry subBlock (`short-input`, `long-input`, `code`) and every selector declares a
  `placeholder`. Secrets read `Enter your {thing}` (`Enter your API key`), free text names what to
  type (`Enter branch name`), formatted values show the shape (`2023-01-01T00:00:00Z`,
  `1 to 1000`), and an optional field with a server-side default names it (`Defaults to the
  database region`). Dropdowns, switches, and `oauth-input` need none.

## Step 4: Add Icon

Do not search for icons yourself. At the end, ask the user to paste the service's SVG, then add
`export function {Service}Icon(props: SVGProps<SVGSVGElement>)` to `apps/sim/components/icons.tsx`,
spreading `props` onto the `<svg>` and keeping the original `viewBox` (`add-block` → Icon Requirement).

The icon renders inside its `bgColor` tile and bare on a neutral page (an integration page's templates)
in light and dark mode:

- **Monochrome** mark: `fill='currentColor'`, not `#fff`/`#000000`; it inherits the right color in
  tiles (`getTileIconColorClass`) and bare. Do not set `iconColor`.
- **Multi-color** logo: keep its fills. Set `iconColor` (a vivid brand hex, never near-black or
  near-white) only if the bare icon should adopt a brand tint.
- A large white body with a tiny vivid accent still vanishes bare: convert the body to `currentColor`.

`bun run check:bare-icons` flags purely monochrome hazards; eyeball partial-accent logos on an
integration page's templates in both modes.

## Step 5: Create Triggers (Optional)

If the service supports webhooks or needs polling, follow the `add-trigger` skill, then wire
`triggers.enabled` / `triggers.available` into the block and spread each trigger's
`getTrigger(id).subBlocks` after the tool subBlocks.

## Step 6: Register Everything

All entries alphabetical:

1. **Tools**: import from `@/tools/{service}` and add `{service}_{action}` keys to `tools` in
   `apps/sim/tools/registry.ts`. Run `bun run generate:tool-metadata` and commit the artifacts:
   client code reads them instead of the registry, so an unregenerated tool is invisible to the UI
   and fails CI (`tool-registry-boundary` skill).
2. **Block**: import `{Service}Block, {Service}BlockMeta` from `@/blocks/blocks/{service}` and add
   each to `BLOCK_REGISTRY` and `BLOCK_META_REGISTRY` in `apps/sim/blocks/registry-maps.ts`
   (`registry.ts` holds only accessors). Run `bun run generate:sdk-names` and commit the new
   `apps/sim/blocks/sdk-names/<type>.json` and `apps/sim/blocks/sdk-names.generated.ts`. Names are
   add-only: never edit or delete an entry; on a merge conflict in the generated module, rerun the
   generator (`check:sdk-names`).
3. **Triggers**: import from `@/triggers/{service}` and add each to `TRIGGER_REGISTRY` in
   `apps/sim/triggers/registry.ts` (`add-trigger` → Step 3).

## Step 7: Configure Deployment Availability

For every integration that uses the shared credential picker, read
`references/deployment-availability.md` before setting the block's `authMode` or
`oauth-input.serviceId`, or adding OAuth scopes. It covers `authMode` per auth type, the OAuth client
capability, every file a new browser OAuth provider touches, service-account
`deploymentRequirement`, and the centralized scope system. Never add a permissive fallback for
missing capability metadata, and never hardcode scope arrays.

## Step 8: Generate and Validate the Catalog

Run `bun run generate` (or at least `generate:tool-metadata`, `generate:docs`,
`generate:deployment-config`), then `bun run check:audits` and, after `git fetch origin staging`,
`bun run apps/sim/scripts/check-block-registry.ts origin/staging`. What each generator and check
covers: `validate-integration/references/derived-artifacts.md`. Review the generated diff, and
commit all of it, including catch-up for pages another PR left stale (`check:docs` fails on
reverted generator output).

`generate:docs` writes `apps/docs/content/docs/integrations/{service}.mdx`. Never hand-edit it
outside the `{/* MANUAL-CONTENT */}` regions (`scripts/README.md`). Write the intro once, in the
`MANUAL-CONTENT-START:intro` region at the top of the page; the generator preserves it:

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

Group bullets by what the user gets done, not one per tool, and describe only operations the block
ships. Voice: `.claude/rules/constitution.md`. Re-run `bun run generate:docs` and confirm the
section survived.

## V2 Integration Pattern

Before creating V2 versions (API-aligned outputs) or sunsetting a V1 block, read
`references/versioned-blocks.md`. `replacedBy` may only be added once the target is GA.

## Checklist

Run the `add-tools`, `add-block`, and `add-trigger` checklists for their parts. Then confirm:

- [ ] Connection flow chosen from the documented methods; app ownership and approval fit the user
- [ ] Picker, tools, and resource selectors share one provider/region binding; connect
      verification, expiry, concurrent workers, rotation, and scope changes are sound
- [ ] For changed auth: existing usage and the migration/removal decision established; any
      compatibility proven through serialization and execution
- [ ] New connection and reconnect flows verified in the running UI
- [ ] Every tool, the block + meta, and every trigger registered; `generate:tool-metadata` and
      `generate:sdk-names` output committed
- [ ] Deployment availability: the checklist at the end of `references/deployment-availability.md`
- [ ] Icon from the user's SVG, spreads props, theme-safe; `bun run check:bare-icons` passes
- [ ] Docs page generated with an accurate `MANUAL-CONTENT-START:intro`; generated
      `packages/deployment-config/src/integrations.json` diff reviewed and committed
- [ ] `check:integration-catalog`, `check:docs`, `check:deployment-config`, and `check-block-registry.ts origin/staging` pass
- [ ] Every tool output and `transformResponse` path checked against documented or live-verified
      JSON; any unknown schema reported to the user
- [ ] Ran the block in a workflow with `sim workflows run <workflowId> --dry` and read the result
      per `add-tools/references/dry-run.md`. Send one write for real only with `--allow <block>`
      against a test resource

## Common Gotchas

1. `oauth-input.serviceId` must match the OAuth provider configuration and the tools' `oauth.provider`.
2. Never pass a `Buffer` directly to `fetch`; convert to `new Uint8Array(buffer)`.
3. Only an existing tool that already accepted base64 `fileContent` keeps that hidden param; new tools take `file` only.
