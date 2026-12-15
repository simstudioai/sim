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

## OAuth scopes (centralized system)

Scopes are maintained in a single source of truth and reused everywhere:

1. **Define scopes** in `lib/oauth/oauth.ts` under `OAUTH_PROVIDERS[provider].services[service].scopes`
2. **Add descriptions** in `SCOPE_DESCRIPTIONS` within `lib/oauth/utils.ts` for the OAuth modal UI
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
- [ ] Added scope descriptions in `SCOPE_DESCRIPTIONS` within `lib/oauth/utils.ts`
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
