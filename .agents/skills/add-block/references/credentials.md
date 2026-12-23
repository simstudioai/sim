# Credentials: service accounts, credential-only successors, OAuth deployment availability

Read with SKILL.md step 3 → Credentials, which holds the basic `oauth-input` template and the scope rules.

## Service-account pickers and `credentialKind`

A plain `oauth-input` already lets users *select* an existing service account: those credentials fold into the picker automatically (a Google service account created for any Google service appears in every Google block's picker). `credentialKind` changes both which credentials the picker lists and which connect actions it offers:

- **omit (default):** OAuth accounts plus any existing service accounts; the only connect action is "Connect account" (OAuth). Use it to let users pick a service account someone set up elsewhere without offering inline setup.
- **`'service-account'`:** service-account credentials *only*, plus an inline setup action that opens the provider's connect modal. Use when a block accepts *only* an app credential.
- **`'any'`:** OAuth accounts *and* service accounts in one grouped dropdown, with a connect action for each. Use when a block supports both (e.g. Slack: a personal account *or* a custom bot).

A service-account-only picker sets `credentialKind: 'service-account'` and `mode: 'basic'` (no scopes), and pairs with an advanced twin:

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

`isSavedCredentialPicker` (`tools/shared/saved-credentials.ts`) treats an `oauth-input` with `canonicalParamId: 'oauthCredential'` as a saved-credential picker when it sets `credentialKind: 'service-account'`, or `credentialKind: 'any'` with a `serviceId` that has a `SAVED_CREDENTIAL_OAUTH` policy (the picker `withSavedCredential` inserts); a mixed picker for an ordinary OAuth provider is not one.

Optional companions: `credentialLabels` (override the picker's section/connect-row copy) and `allowServiceAccounts: true` (trigger-mode only: list service accounts, which triggers otherwise exclude; set it only when the trigger's polling path can resolve a service-account token). The connect modal, provider families (Google JSON key, Atlassian token, token-paste, client-credential, Slack bot), and the preview gate all resolve from `serviceAccountProviderId`; you don't wire them per block.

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

A visible tools-category block with OAuth is deployment-gated. Follow
`add-integration/references/deployment-availability.md` → "Configure deployment availability" for
the one-`serviceId` rule, the `OAUTH_CLIENT_CAPABILITIES` entry and its env fields, and
`generate:deployment-config` for a service-account provider.
