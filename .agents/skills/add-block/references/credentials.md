# Credentials: service accounts, credential-only successors, OAuth deployment availability

Read with SKILL.md → OAuth/Credentials, which holds the basic `oauth-input` template and the scope rules.

## Service-account pickers and `credentialKind`

A service-account-only picker (a saved token or key credential) instead sets
`credentialKind: 'service-account'` and `mode: 'basic'` (no scopes), and pairs with an advanced
twin. `isSavedCredentialPicker` (`tools/shared/saved-credentials.ts`) treats an `oauth-input` with
`canonicalParamId: 'oauthCredential'` as a saved-credential picker when it sets
`credentialKind: 'service-account'`, or `credentialKind: 'any'` with a `serviceId` that has a
`SAVED_CREDENTIAL_OAUTH` policy (the picker `withSavedCredential` inserts); a mixed picker for an
ordinary OAuth provider is not one:
```typescript
{
  id: 'credential',
  title: '{Service} Account',
  type: 'oauth-input',
  serviceId: '{service}',
  credentialKind: 'service-account',
  canonicalParamId: 'oauthCredential',
  mode: 'basic',
  placeholder: 'Select {Service} credential',
  required: true,
},
{
  id: 'manualCredential',
  title: '{Service} Account',
  type: 'short-input',
  canonicalParamId: 'oauthCredential',
  mode: 'advanced',
  placeholder: 'Enter credential ID',
  required: true,
}
```

**Service accounts (shared, app-level credentials):** A plain `oauth-input` already lets users *select* an existing service account — those credentials fold into the picker automatically (a Google service account created for any Google service appears in every Google block's picker). Setting `credentialKind` changes both which credentials the picker lists and which connect actions it offers:

```typescript
{
  id: 'credential',
  title: 'Account',
  type: 'oauth-input',
  serviceId: '{service}',
  requiredScopes: getScopesForService('{service}'),
  credentialKind: 'any',   // omit | 'service-account' | 'any'
}
```

- **omit (default):** lists OAuth accounts + any existing service accounts; the only connect action is "Connect account" (OAuth). Use this for the common "let users pick a service account someone set up elsewhere, but don't offer inline setup" case — no config needed.
- **`'service-account'`:** service-account credentials *only*, plus an inline setup action that opens the provider's connect modal. Use when a block accepts *only* an app credential.
- **`'any'`:** merged picker — OAuth accounts *and* service accounts in one grouped dropdown, with a connect action for each. Use when a block supports both (e.g. Slack: a personal account *or* a custom bot).

When a `'any'` picker covers operations whose tools need a scope the OAuth app never requests, list them in `serviceAccountOperations`: the picker drops its OAuth group and connect row for those operations. It limits only what the picker offers. A saved OAuth credential keeps its value and still runs, and the advanced credential ID field is unaffected. If the app requests the scope only in some deployments, derive the list from `getScopesForService('{service}')` (see `slack_v2`).

Optional companions: `credentialLabels` (override the picker's section/connect-row copy) and `allowServiceAccounts: true` (trigger-mode only — list service accounts, which triggers otherwise exclude; set only when the trigger's polling path can resolve a service-account token). The connect modal, provider families (Google JSON key, Atlassian token, token-paste, client-credential, Slack bot), and the preview gate are all resolved from `serviceAccountProviderId` — you don't wire them per block.

## Credential-only successor (replacing inline secrets)

A block that takes a secret inline keeps running for existing workflows; the saved-credential
version is a new block type that spreads it. Keep the successor an object literal with the picker
written inline, because the docs generator reads the source text:

```typescript
export const ServiceV2Block: BlockConfig = {
  ...ServiceBlock,
  type: 'service_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(ServiceBlock, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'service',
    title: 'Service Credential',
  }),
}
```

- The legacy block changes only by `hideFromToolbar: true` and `sunset: { status: 'legacy',
  replacedBy: 'service_v2' }` (an older `_v2` points at the new `_v3`). Register both types.
- `withSavedCredential` (`blocks/utils.ts`) swaps exactly the fields its policy in
  `SAVED_CREDENTIAL_OAUTH` supplies for the picker, places it directly under the operation
  dropdown, inherits the replaced fields' `condition` and `required`, and leaves trigger-mode
  fields alone. Pass `required` when the replaced fields disagree (an optional host), and `params`
  only when the legacy params builder validates the secret: extract that builder so the legacy
  block calls it unchanged (`blocks/legacy-builders.test.ts`) and the successor skips the check.
- Add the pair to `serializer/saved-credentials.test.ts` (`optionalIds` for replaced fields the
  legacy block never required), and grep for code that hard-codes the legacy type (`getBlock`,
  `integration.type ===`, availability lookups), which now resolves to the successor.

## OAuth deployment availability (required for integration blocks)

A visible tools-category block with OAuth is deployment-gated. Its `oauth-input.serviceId` is
projected into `packages/deployment-config/src/integrations.json`, then resolved through
`resolveOAuthClientCapabilityId()` in `packages/deployment-config/src/env-capabilities.ts`.

When adding or changing an OAuth integration block:

1. Keep exactly one distinct OAuth `serviceId` across the block's `oauth-input` subBlocks.
2. For browser OAuth, or a service-account path with `deploymentRequirement: 'oauth-client'`,
   confirm that service ID resolves to an entry in `OAUTH_CLIENT_CAPABILITIES`. An independent
   service-account path (no `deploymentRequirement`) needs no capability entry. Google and
   Microsoft service IDs intentionally share their provider-level capability; do not add duplicate
   entries for those aliases.
3. For a new capability, add its required client fields to `OAUTH_CLIENT_CAPABILITIES` and ensure
   every referenced field exists in the env schema in `apps/sim/lib/core/config/env.ts`. Then add
   the matching `text` or `secret` input modes to `OAUTH_CLIENT_SETUP_FIELDS` in
   `packages/sim-setup/src/capability-config.ts`. The CLI catalog is exhaustively typed and checked
   against the runtime field list; do not infer secrecy from the field name.
4. If the canonical OAuth service declares `serviceAccountProviderId`, run
   `bun run generate:deployment-config`; this regenerates the provider-ID facts in
   `packages/deployment-config/src/service-account-providers.generated.ts`. Never hand-edit that
   generated map. Add `deploymentRequirement` policy in
   `packages/deployment-config/src/service-account-metadata.ts` only when the service-account path
   is preview-gated or depends on the OAuth client fields; otherwise omit it.

Missing capability metadata is a runtime configuration error, not a reason to make the integration
silently available.
