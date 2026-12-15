# Deployment availability and browser OAuth scopes

Read this before setting a block's `authMode` or `oauth-input.serviceId`, and before adding OAuth scopes. It is Step 7 of the `add-integration` skill in full, plus the centralized scope system.

## Configure deployment availability

Do this for every integration that uses the shared credential picker. Only a connection that
depends on deployment-wide OAuth client fields needs an OAuth client capability; a customer-owned
service account must remain available without those fields.

The block's `oauth-input.serviceId` is the canonical link between the generated integration catalog,
the OAuth service configuration, deployment availability, and the setup CLI.

1. Set `authMode: AuthMode.OAuth` for integrations using browser OAuth or customer-owned OAuth
   client credentials. Token-only service accounts can retain `AuthMode.ApiKey` with the shared
   picker, as Coda does; `oauth-input` alone does not determine the authentication protocol.
   No registration is needed for the saved credential path: `bun run generate:docs` records the
   picker's `serviceId` as `oauthServiceId` in the integrations catalog for every auth type, and
   `packages/deployment-config/src/integration-availability.ts` maps it automatically.
   For OAuth integrations, this value lets the catalog discover the connection flow instead of
   routing "Add to Sim" to chat. Ensure the block has exactly one distinct OAuth `serviceId`
   matching the canonical service in `apps/sim/lib/oauth/oauth.ts`. The canonical service's
   `authType` selects browser OAuth or the service-account modal. Verify the resulting catalog
   and block connection actions for the chosen authentication method.
2. For browser OAuth, confirm `resolveOAuthClientCapabilityId(serviceId)` resolves to the intended provider entry in
   `OAUTH_CLIENT_CAPABILITIES` in `packages/deployment-config/src/env-capabilities.ts`. Google and
   Microsoft service IDs deliberately share provider-level capabilities.
3. For a new browser OAuth provider, add the required client fields to `OAUTH_CLIENT_CAPABILITIES`, add
   every referenced field to the env schema in `apps/sim/lib/core/config/env.ts`, and add the
   matching `text` or `secret` entries to `OAUTH_CLIENT_SETUP_FIELDS` in
   `packages/sim-setup/src/capability-config.ts`. Do not create integration-specific setup logic or
   infer secret fields from naming; the CLI mapping is exhaustively checked against the runtime
   fields.
4. If the canonical OAuth service has `serviceAccountProviderId`, run
   `bun run generate:deployment-config` to refresh
   `packages/deployment-config/src/service-account-providers.generated.ts`; never hand-edit the
   generated provider-ID map. In `packages/deployment-config/src/service-account-metadata.ts`, use:
   - no `deploymentRequirement` when the service-account path works independently of OAuth client fields;
   - `'oauth-client'` when it requires the same deployment OAuth client fields;
   - `'preview-gated'` when availability is controlled by the service-account preview block.
   For a service-account-only default, set the canonical service's `authType: 'service_account'`
   and `serviceAccountProviderId`. Verify both block availability and the connect modal with no
   deployment OAuth credentials configured. An existing browser OAuth path may remain for legacy
   credentials without becoming a prerequisite for the new path.

Never add a permissive fallback for missing capability metadata. A browser OAuth connection without
a resolvable capability must fail validation; an independent service account uses its own metadata.

## Wire a new browser OAuth provider

A new authorization-code provider needs all of these, besides the capability fields above. Copy an
existing provider of the same shape (Webflow for a simple one) through each file:

1. `apps/sim/lib/oauth/types.ts`: add the provider id to the `OAuthProvider` union and the service id
   to the `OAuthService` union.
2. `apps/sim/lib/oauth/oauth.ts`: the `OAUTH_PROVIDERS` entry (service, `providerId`, scopes).
3. `apps/sim/lib/api/contracts/v2/credentials.ts`: add the provider id to
   `V2_OAUTH_CONNECTION_PROVIDER_IDS`. `credentials.test.ts` requires it to equal
   `getAllOAuthServices()` filtered to `authType === 'oauth'`, flattened to each service's `providerId`
   then its `additionalProviderIds`, in `OAUTH_PROVIDERS` iteration order: insert the new id at that
   flattened position, not by counting `OAUTH_PROVIDERS` entries.
4. `apps/sim/lib/oauth/refresh.server.ts`: a `case` in `getProviderAuthConfig` with the token
   endpoint, `useBasicAuth` (how the token endpoint takes client credentials), and
   `supportsRefreshTokenRotation`. Without it every refresh throws `Unsupported provider`.
5. `apps/sim/lib/auth/connectors/providers.ts`: the Better Auth provider in `buildConnectorProviders`
   (authorization and token URLs, `redirectURI` ending `/api/auth/oauth2/callback/<providerId>`,
   `scopes: getCanonicalScopesForProvider(...)`, `getUserInfo`).

`getUserInfo` returns `{ id, name, email, emailVerified, createdAt, updatedAt }` (`emailVerified` is `false` unless the provider reports the address as verified, as Salesforce does), or `null`
to fail the connect (rethrow when `isUnavailableFailure(error)`):

- `id` is `` `<stable external id>-${generateId()}` `` (a `<providerId>-` prefix, as Wealthbox uses, is
  optional). `account.create.after` in `lib/auth/auth.ts` strips the random suffix
  (`stableExternalAccountId`) and merges earlier rows of the same user and provider with the same
  stable part, so it must identify the authorizing user, never an arbitrary member (see the Attio
  comment).
- `email` must be truthy or Better Auth rejects the callback: use the real address, else
  `syntheticConnectorEmail(providerId, stableId)` from `@/lib/auth/connector-email`.
- Call only an identity endpoint that the granted scopes cover or that needs no scope (Attio's
  `/v2/self`). A call that can 403 makes every connection fail. With no identity endpoint, make no
  call and derive the id from a hash of the refresh token, or of the access token when there is none
  (Wealthbox's fallback); such rows merge on reconnect only when the new token hashes the same.

Credential Groups (`lib/credential-groups/providers.ts`) and managed OAuth
(`lib/auth/connectors/managed-oauth.ts`) are opt-in; a new provider does not need them.

## OAuth scopes (centralized system)

Scopes are maintained in a single source of truth and reused everywhere:

1. **Define scopes** in `lib/oauth/oauth.ts` under `OAUTH_PROVIDERS[provider].services[service].scopes`
2. **Add descriptions** in `SCOPE_DESCRIPTIONS` within `lib/oauth/utils.ts` for the OAuth modal UI. A
   generic scope name another provider could reuse (`read`, `tasks:read`, `users:read`) goes under the
   provider id in `PROVIDER_SCOPE_DESCRIPTIONS` in the same file (Trello, Linear); `getScopeDescription`
   checks that map first.
3. **Reference in `lib/auth/connectors/providers.ts`** (`buildConnectorProviders`) using `getCanonicalScopesForProvider(providerId)` from `@/lib/oauth/utils`
4. **Reference in blocks** using `getScopesForService(serviceId)` from `@/lib/oauth/utils`

**Never hardcode scope arrays** in the Better Auth connector providers or block `requiredScopes`. Always import from the centralized source.

```typescript
// In lib/auth/connectors/providers.ts (Better Auth connector providers)
scopes: getCanonicalScopesForProvider('{service}'),

// In block credential sub-block
requiredScopes: getScopesForService('{service}'),
```

## Checklist

### Browser OAuth Scopes (if authorization-code flow is supported)
- [ ] Defined scopes in `lib/oauth/oauth.ts` under `OAUTH_PROVIDERS`
- [ ] Added scope descriptions in `SCOPE_DESCRIPTIONS`, or `PROVIDER_SCOPE_DESCRIPTIONS` for generic scope names, within `lib/oauth/utils.ts`
- [ ] New provider: `OAuthProvider`/`OAuthService` unions, `V2_OAUTH_CONNECTION_PROVIDER_IDS` in `OAUTH_PROVIDERS` order, a `getProviderAuthConfig` case, and a connector provider whose `getUserInfo` follows "Wire a new browser OAuth provider"
- [ ] Used `getCanonicalScopesForProvider()` in `lib/auth/connectors/providers.ts` (never hardcode)
- [ ] Used `getScopesForService()` for the browser OAuth permissions the block needs (never hardcode)
- [ ] A picker that also accepts service accounts does not require broader scopes than every supported
      connection needs; per-connection service-account permissions are validated by the descriptor/minter

### Deployment Availability (if using the saved-credential picker)
- [ ] Block declares exactly one distinct `oauth-input.serviceId`
- [ ] Browser OAuth resolves to the intended `OAUTH_CLIENT_CAPABILITIES` entry; independent service accounts work without deployment OAuth fields
- [ ] Every new OAuth capability field exists in `apps/sim/lib/core/config/env.ts`
- [ ] Runtime OAuth fields live in `OAUTH_CLIENT_CAPABILITIES`; matching CLI input modes live in the exhaustively checked `OAUTH_CLIENT_SETUP_FIELDS`
- [ ] If `serviceAccountProviderId` is configured, `SERVICE_ACCOUNT_METADATA_BY_OAUTH_SERVICE_ID` has the matching projection and deployment requirement
