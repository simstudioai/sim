---
name: validate-connector
description: Audit an existing Sim knowledge base connector against its service's API docs and the add-connector conventions, report findings by severity, and fix them. Use when reviewing or checking a connector in `apps/sim/connectors/{service}/`.
argument-hint: <service-name> [api-docs-url]
---

# Validate Connector

`add-connector` is the source of truth for connector conventions; this skill checks a connector against those rules and the service's API docs, then fixes what it finds.

## Identify the runtime under review

For **Sim Search**, validate the [live provider registration and access pipeline](../../../apps/sim/lib/knowledge/live/README.md#adding-a-live-search-connector): catalog and metadata parity, both search/read handlers, current member grants, service-source restrictions, safe scoped references, pagination, provenance, and provider failure behavior. Test real localhost setup/search/read with authorized fixtures when available, and report those results separately from mocked provider tests. Live Search must not enqueue content indexing or background ACL/directory builds; GitLab still computes request-time permissions or uses current CSV grants.

The steps below apply to ordinary workspace KB connectors only. Don't require a live-only provider to implement content hashes, ingestion cursors, embeddings, or stored ACL snapshots.

## Step 1: Read every file

```
apps/sim/connectors/{service}/meta.ts        # ConnectorMeta (icon, name, auth, configFields, tagDefinitions)
apps/sim/connectors/{service}/{service}.ts   # Runtime: spreads the meta + runtime functions
apps/sim/connectors/{service}/index.ts       # Barrel export
apps/sim/connectors/registry.ts              # Client-safe meta registry (CONNECTOR_META_REGISTRY)
apps/sim/connectors/registry.server.ts       # Server registry (CONNECTOR_REGISTRY)
apps/sim/connectors/types.ts                 # ConnectorMeta, ConnectorConfig, ExternalDocument
apps/sim/connectors/utils.ts                 # Shared helpers
apps/sim/lib/oauth/oauth.ts                  # OAUTH_PROVIDERS: source of truth for scopes
apps/sim/lib/oauth/utils.ts                  # getCanonicalScopesForProvider, getScopesForService, SCOPE_DESCRIPTIONS
apps/sim/lib/oauth/types.ts                  # OAuthService union
apps/sim/lib/oauth/refresh.server.ts         # getProviderAuthConfig: token refresh settings
apps/sim/components/icons.tsx                # Service icon
```

If the connector uses selectors, also read `apps/sim/lib/selectors/manifest.ts`, `types.ts`, `context.ts`, `server/registry.ts`, and the matching file in `server/providers/`, and apply the `validate-selector` skill to each key. There is no client provider selector registry.

## Step 2: Pull the API docs

The official docs are the source of truth for endpoints, methods, auth headers, parameters, response shapes, pagination, rate limits, error formats, and OAuth scopes. Use Context7 or WebFetch; if both fail, mark which claims rest on training knowledge rather than verified docs.

The add-connector hard rule applies: if the docs don't clearly show list or fetch responses, metadata fields, or pagination shapes, say so instead of treating probable shapes as validated, and recommend sample responses, live test credentials, or trimming the connector to documented fields.

## Step 3: API calls

For every call in `listDocuments`, `getDocument`, `validateConfig`, and their helpers:

- **URL and method**: base URL matches the API version; paths, methods, and query parameter names match the docs; path parameters are encoded.
- **Headers**: correct auth header (`Authorization: Bearer ${accessToken}` for OAuth, the documented header for API keys); `Content-Type` on bodies; service headers present (`Notion-Version`, `Dropbox-API-Arg`); nothing unsupported.
- **Bodies**: field names and types match; required fields always sent; optional fields omitted rather than sent as `null` or empty unless the API expects that.
- **Sanitization**: OData `$filter` escapes `'` as `''`; SOQL escapes `'` as `\'`; GraphQL values go in variables, never the query string; a single ID path segment uses `safeUrlPathSegment(value, 'paramName')` from `@/tools/url-path`, and query values `encodeURIComponent()`. URL-type config fields (`siteUrl`, `instanceUrl`) are trimmed, stripped of a trailing `/`, and of `https://` when the API wants a bare domain.
- **Response parsing**: the right path is traversed (`data.results` vs `data.items`); field names match what the API returns; nullable fields are handled; errors are checked before data is read; every extracted field and pagination value is backed by docs or a live sample.

## Step 4: OAuth scopes (OAuth connectors)

- Every scope in `requiredScopes` is a real, current scope for the service, and none is unneeded.
- `requiredScopes` ⊆ the provider's `OAUTH_PROVIDERS[providerGroup].services[serviceId].scopes`. A missing one is **critical**: the connector fails at runtime.
- Each endpoint's documented scope is in `requiredScopes`; a gap is a **warning**.
- In `getProviderAuthConfig` (`lib/oauth/refresh.server.ts`): `useBasicAuth` matches the token exchange, `supportsRefreshTokenRotation` matches whether the service rotates refresh tokens, and the token endpoint is correct.

## Step 5: Pagination

- Cursor parameter and response field (`next_cursor`, `nextPageToken`, `@odata.nextLink`, `offset`) match the docs; `hasMore` and `nextCursor` are derived correctly; page size is within the API's maximum.
- A `maxItems` cap is applied across pages via `syncContext.totalDocsFetched`, the last request asks for `Math.min(PAGE_SIZE, remaining)`, and there are no off-by-one errors.
- No pagination limit, documented or not, is hit silently (HubSpot search's 10k cap).
- `syncContext` caches cross-page state (user names, field maps, instance URLs) initialized on the first page.
- **Deletion safety**: every path where `listDocuments` can return less than the full source set follows the add-connector `listingCapped` rules. Check it against `checkpoint.unsafe` in `lib/knowledge/connectors/listing-checkpoint.ts`.

## Step 6: Conventions from add-connector

Check each rule in `add-connector` against the code; it states the rule and the reason:

- **Meta/runtime split**: `meta.ts` imports only the icon, the `ConnectorMeta` type, and pure data; any server import there (`@/lib/knowledge/...`, `input-validation.server`, `fetchWithRetry`) is **critical**. `{service}.ts` spreads the meta first and duplicates none of its fields.
- **Registries**: barrel export; entries in both `registry.ts` (importing `meta.ts`) and `registry.server.ts` under the same snake_case key as the `id`, alphabetical in both.
- **Config fields**: every field sets `id`, `title`, `type`, and an explicit `required`; dropdowns have `options`; selectors follow Dynamic Selectors (Canonical Pairs).
- **Content Deferral**: no per-document download inside `listDocuments`; one stub function builds the metadata-based `contentHash` for both paths.
- **`getDocument`**: follows What `getDocument` returns (full document, `markSkipped`, `null` only when gone, throw otherwise; never `content: ''`); handles every content type `listDocuments` produces rather than one hardcoded endpoint; forwards `syncContext` when it needs cached state; doesn't re-fetch data the first response already carried.
- **Body caps**: every content body is read under a byte cap; byte limits compare `Buffer.byteLength(text, 'utf8')`, not `text.length`.
- **Content**: HTML goes through `htmlToPlainText`; nested blocks, table cells, and code blocks aren't dropped; any truncation is logged; `title` has a fallback; `sourceUrl` is absolute; `metadata` holds every field `mapTags` reads.
- **Tags**: every `tagDefinitions` id is returned by `mapTags` and vice versa; `fieldType` matches the data; dates use `parseTagDate`, arrays `joinTagArray`, numbers are checked for `NaN`.
- **Retries**: every external call goes through `fetchWithRetry` (or `secureFetchWithRetry` for user-controlled hosts), with `VALIDATE_RETRY_OPTIONS` threaded through every helper `validateConfig` calls.
- **`validateConfig`**: checks required fields and numeric caps before any call, makes one cheap call (never a full listing), and returns `{ valid: false, error }` with a readable message instead of throwing.

## Step 7: Efficiency and robustness

- Request only needed fields where the API supports selection (`$select`, `sysparm_fields`, `fields`), in both `listDocuments` and `getDocument`.
- Reuse results a helper already fetched instead of a second call.
- Batch per-item calls with `Promise.all` at a concurrency of 3–5; no unbounded `Promise.all` over large arrays; no unhandled rejections.
- A single document's failure is logged without aborting the sync; error messages include the status code.
- Logging uses `createLogger`: progress at `info`, failures at `warn` or `error` with context.

## Step 8: Report and fix

Group findings by severity.

**Critical** (runtime errors, data loss, auth failures):
- Wrong endpoint URL or method; wrong response field path; SOQL/query fields that don't exist
- `requiredScopes` not a subset of the provider's scopes
- Pagination that silently hits a limit, documented or not
- Missing `syncContext.listingCapped = true` on a capped or error-truncated listing (the engine deletes unseen documents)
- Missing error handling that crashes the sync
- Unescaped user input in OData `$filter`, SOQL, or query strings
- Per-document download in `listDocuments` without `contentDeferred: true`
- `contentHash` differing between the listing stub and `getDocument` (reprocessed every sync)
- A server import in `meta.ts`, or a connector missing from `registry.ts` or registered there through its runtime module
- A selector that resolves shared secrets in the browser, lacks scope or credential provider binding, pairs hidden authentication with a user-controlled destination, or forwards protected provider data to the client

**Warning** (incorrect behavior, data quality, convention violations):
- HTML not stripped; silent truncation; `text.length` used for a byte limit
- `getDocument` not forwarding `syncContext`, or hardcoded to one content type
- A `mapTags` key with no `tagDefinition`
- Wrong `useBasicAuth` or `supportsRefreshTokenRotation`
- Scope names the API doesn't recognize; private resources excluded from lookup despite available scopes
- URL config fields not normalized
- `VALIDATE_RETRY_OPTIONS` not threaded through `validateConfig` helpers

**Suggestion**:
- Incremental sync the API supports but the connector lacks
- Scopes that could be narrower; a more specific `sourceUrl`
- Missing `orderBy` for deterministic pagination
- Repeated calls that could be cached in `syncContext`, or sequential calls that could be batched
- Missing field selection; re-fetching data already returned; a full `PAGE_SIZE` request when fewer records remain

Fix every critical and warning finding; apply suggestions where they don't add complexity. Then confirm:

1. `bun run lint` and `bun run type-check` pass.
2. Every modified file is re-read and correct.
3. Any source schema still unknown is reported to the user, not guessed.
