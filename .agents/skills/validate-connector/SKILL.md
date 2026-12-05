---
name: validate-connector
description: Validate an existing knowledge base connector against its service's API docs
argument-hint: <service-name> [api-docs-url]
---

# Validate Connector

## Identify the runtime under review

For **Sim Search**, validate the [live provider registration and access pipeline](../../../apps/sim/lib/sim-search/live/README.md#adding-a-live-search-connector): catalog and metadata parity, both search/read handlers, current member grants, service-source restrictions, safe scoped references, pagination, provenance, and provider failure behavior. Test real localhost setup/search/read with authorized fixtures when available, and keep those results distinct from mocked provider tests. Live Search must not enqueue content indexing or background ACL/directory builds; GitLab still computes request-time permissions or uses current CSV grants.

The checks below apply to ordinary workspace KB connectors only. Don't require a live-only provider to implement content hashes, ingestion cursors, embeddings, or stored ACL snapshots.

The rules are in `/add-connector`; this skill is the audit procedure. Read every file in `apps/sim/connectors/{service}/`, its two registry entries, and its OAuth service, and apply the `validate-selector` skill to any selector key. The official API docs are the source of truth; note any claim you could only check against training knowledge, and report unknown schemas instead of guessing.

## Checks

**Requests.** URLs, methods, auth headers, service headers (`Notion-Version`), and body fields match the docs; optional fields are omitted rather than sent empty. User values in query languages are escaped: OData `$filter` doubles single quotes, SOQL escapes them with `\'`, GraphQL passes variables instead of interpolating. URL-type config fields are trimmed and normalized (scheme, trailing slash) to what the API expects.

**Scopes.** Every scope in `requiredScopes` is real, exists in the provider's `OAUTH_PROVIDERS` entry (otherwise the connector fails at runtime), and covers every endpoint the connector calls, with nothing extra. Check the provider's token refresh settings (`useBasicAuth`, `supportsRefreshTokenRotation`, token URL) in `getProviderAuthConfig` (`apps/sim/lib/oauth/refresh.server.ts`).

**Pagination.** Cursor names and `hasMore` follow the docs; a `maxItems` cap is applied across pages through `syncContext.totalDocsFetched`, with the last page requesting `Math.min(PAGE_SIZE, remaining)`; page size stays within the API maximum; no undocumented ceiling (HubSpot search stops at 10k) is hit silently. Every truncation path sets `listingCapped` per `/add-connector`. Cross-page state (user names, field maps, instance URLs) is cached in `syncContext`.

**Documents.** Deferral and `contentHash` per `/add-connector`. Content is not silently dropped (nested blocks, tables, code) or truncated without a warning, blank documents are filtered, and byte limits use `Buffer.byteLength`, not `text.length`. `externalId` is stable; `title` has a fallback.

**Tags.** Every `tagDefinitions` id is produced by `mapTags` and vice versa, `fieldType` matches the data, numbers are checked for `NaN`, and the metadata keys read exist in what `listDocuments`/`getDocument` store.

**Config and validation.** Every config field sets `required` explicitly. `validateConfig` checks required and numeric fields first, makes one lightweight call, uses `VALIDATE_RETRY_OPTIONS`, and returns friendly `{ valid: false, error }` messages.

**`getDocument`.** Returns `null` on 404, handles every type `listDocuments` emits (pages *and* blogposts), forwards `syncContext` when it needs cached state, and doesn't re-fetch data the first response already held.

**Efficiency and isolation.** Where the API supports field selection (`$select`, `fields`), it is used in both list and get; per-item calls batched with a concurrency of 3–5, never an unbounded `Promise.all`; one document's failure is logged without aborting the sync; error messages carry status codes.

## Report and fix

Report as **Critical** (data loss, including a missing `listingCapped`; auth or scope failures; query injection; per-document downloads during listing; a hash mismatch between stub and full document; a server import in `meta.ts` or a missing meta registry entry, which breaks the client bundle or the UI; a selector boundary break), **Warning** (data quality and conventions: raw HTML, unforwarded `syncContext`, single-type `getDocument`, tag gaps, refresh config, unnormalized URLs, silent truncation), and **Suggestion** (efficiency: incremental sync, field selection, batching, deterministic `orderBy`). Fix every critical and warning, and suggestions where cheap.
