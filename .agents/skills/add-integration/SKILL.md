---
name: add-integration
description: Add a complete Sim integration from API docs, covering tools, block, icon, optional triggers, registrations, resolved-secret/model-input safety, and integration conventions. Use when introducing a new service under `apps/sim/tools`, `apps/sim/blocks`, and `apps/sim/triggers`.
argument-hint: <service-name> [api-docs-url]
---

# Add Integration

Order: research → tools (`/add-tools`) → block (`/add-block`) → icon → optional triggers (`/add-trigger`) → registration → deployment availability → docs. Per-file rules load from `apps/sim/tools/AGENTS.md`, `apps/sim/blocks/AGENTS.md`, and `apps/sim/triggers/AGENTS.md` as you edit those folders.

## 1. Research

Read the official docs (Context7 or WebFetch) and note: the supported auth grants, who owns the app, and which permissions each operation needs; the operations; required and optional params; and which response shapes are actually documented. An undocumented response shape stops that tool (see `apps/sim/tools/AGENTS.md`).

### Choose the connection flow

"OAuth" names a protocol; it does not imply a browser redirect or a deployment-wide client ID. Compare the supported paths and pick the simplest one for the intended user:

| Provider method | Sim pattern | Verify in the docs |
| --- | --- | --- |
| Authorization code | Shared OAuth app and consent flow | Partner approval, redirect URIs, tenant consent, scopes, refresh-token rotation |
| Customer-owned client credentials | Saved `service_account` credential (client ID + secret) | Internal-app eligibility, grant activation, scope syntax, token lifetime, revocation |
| API key or personal access token | Saved token credential (below) | Token permissions, identity check, expiry, rotation |
| Private key, certificate, service-account JSON | Existing key-based service-account framework | Signing algorithm, audience, subject, tenant binding, key rotation |
| Cloud workload identity (AWS role, Databricks/Snowflake/Entra/GCP federation) | Keyless credential: Sim signs a short-lived OIDC token the customer's cloud trusts; add the provider to the tables in `lib/credentials/workload-identity/audiences.ts` | Accepted issuer and audience, how the trust pins the subject, token lifetime |

- Don't present customer-owned credentials as a way around a provider's approval process for a shared public integration; explain the supported account type in the setup docs. Keep existing OAuth connections working unless removal is explicitly authorized.
- Client credentials extend `apps/sim/lib/credentials/client-credential-accounts/`; tokens extend `token-service-accounts/`. Reuse the connect modal, encrypted storage, credential operations, and execution-time resolver. Never collect reusable secrets on every block, invent a credential route, or store a short-lived access token as if it were permanent.
- Verify the token lifecycle end to end: connect check, expiry, rotation, permission changes, concurrent workers. If minting invalidates earlier tokens, coordinate per provider app identity (across duplicate saved credentials too), not per process. A cache hit must never authenticate a wrong secret or widen permissions. Bound token responses and retries, refuse credential-bearing redirects, and never put secrets or provider bodies in errors.
- Offer explicit permission choices when operations need different access, and keep region and permission choices on reconnect. Use documented identity endpoints rather than guessing who a client-credentials token represents. Per-connection scopes live in the descriptor and the credential, not a block `requiredScopes` that would reject read-only connections.
- Browser OAuth scopes live once in `OAUTH_PROVIDERS` (`lib/oauth/oauth.ts`), with descriptions in `SCOPE_DESCRIPTIONS` (`lib/oauth/utils.ts`). Blocks read them with `getScopesForService`, connector providers (`lib/auth/connectors/providers.ts`) with `getCanonicalScopesForProvider`; never hardcode a scope array, and request no scope a tool doesn't need.

### Token credentials (API key, personal access token, token + host)

A pasted key or token comes through a saved token credential, so one verified credential serves every block. Wire it by service id:

1. `apps/sim/lib/credentials/token-service-accounts/descriptors.ts`: a provider id and descriptor. Fields are `apiToken`, plus `domain` for a host, instance URL, or region and `providerWorkspaceId` for an account or org id; every listed field is required. Set `url: true` on a `domain` whose scheme or path matters, so the form sends it as typed.
2. `validators/token-checks.ts`: one `tokenCheckValidator` (register it in `server.ts`; a check that needs more gets its own file, like `validators/higgsfield.ts`). Make one cheap documented read on the tools' own host with the tools' own auth, reusing their header and URL builders. Normalize `domain` and `workspaceId` to exactly the form the tools build URLs from, and throw for anything that could steer the host or path (`normalizeHttpBaseUrl`, `allowedDomain`, `refuseUnsafeTypedUrl`); the normalized domain is what gets stored. Set `egress` when the user chooses the host. Add `forbiddenMeansScoped`, `rejectsKey`, or `provesKey` only for documented replies (probe a fake key to see how a bad one answers), and `errorBodyEchoesToken` when an error body echoes the token.
3. `apps/sim/lib/oauth/oauth.ts` and `types.ts`: the service entry (`authType: 'service_account'`, `serviceAccountProviderId`).
4. Tools: a new integration's tools take a hidden `accessToken` and declare `oauth: { required: true, provider: '<service>', credentialKind: 'service-account' }`, pinning any host or account param in `authoritativeParams` (Flow's and Snowflake's tools). Existing tools that took the token inline (successors) use `tokenCredentialOAuth(...)` in `apps/sim/tools/shared/saved-credentials.ts`, listed in `SAVED_CREDENTIAL_OAUTH`.
5. Block: the inline picker or a credential-only successor (`/add-block` → Credentials).

This pattern doesn't fit hosted-key tools, model-provider keys, username/password or two-secret logins, or a host chosen per call.

### Changing an existing integration

Inspect persisted workflow serialization as well as the visible form before removing old auth fields, and establish whether existing users need a migration. Don't add permanent legacy branches speculatively when removal is authorized; when compatibility is needed, prove old values survive serialization and execution (hiding a field is not proof). If the user authorizes a production usage check, query only aggregate usage/auth-shape evidence and keep identities, secrets, and that evidence out of commits and PRs.

## 2–3. Tools and block

Follow `/add-tools`, then `/add-block`. Exemplars: `apps/sim/tools/higgsfield/` + `apps/sim/blocks/blocks/higgsfield.ts` (saved token credential), `apps/sim/tools/google_tasks/` + `apps/sim/blocks/blocks/google_tasks.ts` (browser OAuth). File uploads run in a registered in-process operation (`apps/sim/tools/dropbox/upload.ts`, `apps/sim/lib/internal/dropbox/`), with the block normalizing the canonical `file` param via `normalizeFileInput` in `tools.config.params`. The handler authorizes every stored file before reading bytes and enforces declared and actual byte caps.

## 4. Icon

Don't search for icons: at the end, ask the user to paste the service's SVG (usually from its brand or press kit). Add `{Service}Icon` to `apps/sim/components/icons.tsx`, spreading props and keeping the original `viewBox`. The icon also renders bare on the home Suggested actions list, so a white or black mark draws with `currentColor`; for a logo whose body is white negative space around a small accent, convert the body to `currentColor` and look at that list in light and dark mode.

## 5. Triggers

Optional; `/add-trigger`.

## 6. Registration and deployment availability

Register tools in `tools/registry.ts`, the block and meta in `blocks/registry-maps.ts`, triggers in `triggers/registry.ts`, then run the root gate (`bun run generate` and the checks).

For any block using the shared credential picker, `oauth-input.serviceId` links the catalog, the OAuth service, deployment availability, and the setup CLI:

- `authMode: AuthMode.OAuth` for browser OAuth and customer-owned client credentials. A token-only block may keep `AuthMode.ApiKey` with the picker (as Coda does) and registers its service id and block type in `tokenCredentialIntegrationTypes` (`packages/deployment-config/src/integration-availability.ts`). The canonical service's `authType` selects browser OAuth or the service-account modal; verify the catalog and the connect action match the method you chose.
- A new browser OAuth provider adds its client fields to `OAUTH_CLIENT_CAPABILITIES` (`packages/deployment-config/src/env-capabilities.ts`), every one of them to `apps/sim/lib/core/config/env.ts` (nothing checks this), and `text`/`secret` modes to `OAUTH_CLIENT_SETUP_FIELDS` (`packages/sim-setup/src/capability-config.ts`). Google and Microsoft service ids deliberately share provider-level capabilities.
- A service-account path sets `deploymentRequirement` in `packages/deployment-config/src/service-account-metadata.ts`: omit it when the path works without OAuth client fields, `'oauth-client'` when it needs them, `'preview-gated'` when a preview block controls it. Verify availability and the connect modal with no deployment OAuth credentials configured; a legacy browser OAuth path may stay without becoming a prerequisite.
- Never add a permissive fallback for missing capability metadata: an unresolvable browser OAuth connection must fail validation.

## 7. Docs intro

The generated page `apps/docs/content/docs/integrations/{service}.mdx` keeps one hand-written region: a `{/* MANUAL-CONTENT-START:intro */}` block directly under `<BlockInfoCard />`. Write it after the first generate, shaped like `apps/docs/content/docs/integrations/higgsfield.mdx`: one sentence on what the service is (linked), "With the {Service} block, you can:" bullets grouped by outcome rather than one per tool, how to connect when it isn't OAuth, and one line on what agents do with it in Sim. Describe only operations the block ships, in the voice of `.claude/rules/constitution.md`, then regenerate and confirm the section survived.

Commit the generators' full output, including catch-up for pages another PR left stale; investigate any hunk that loses content rather than reverting it.

## Versioning

- V2 tools take a `_v2` id suffix, version `2.0.0`, and flat API-aligned outputs; a V2 block selects them with `createVersionedToolSelector` (`blocks/utils.ts`).
- The V1 block gets "(Legacy)" in its name (not for a credential-only successor), `hideFromToolbar: true`, and `sunset: { status: 'legacy', replacedBy }`. Add `replacedBy` only once the target is GA: if v2 is preview-gated, leave v1 alone and drop `preview` in the same commit that adds the sunset, or the build breaks in between.

## Finish

Run the block in a workflow with `sim workflows run <workflowId> --dry` to prove each tool's effect (`/add-tools` → Declaring the effect), and confirm new and reconnect flows in the running UI. Then audit with `/validate-integration`.
