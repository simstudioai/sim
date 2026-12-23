---
name: add-connector
description: Add or update a Sim knowledge base connector that syncs documents from an external source (auth mode, config fields, pagination, document mapping, tags, registry wiring). Use when working in `apps/sim/connectors/{service}/` or adding a new external document source.
argument-hint: <service-name> [api-docs-url]
---

# Add Connector

## Choose the runtime first

For **Sim Search**, follow [the federated Search developer guide](../../../apps/sim/lib/knowledge/live/README.md#adding-a-live-search-connector) instead. Its browser-safe provider catalog owns provider IDs, API origins, credential aliases, and account modes; its typed runtime registry requires both search and read handlers. `ConnectorMeta` still owns logos and setup fields. Member mode has no admin resource filters. Service mode requires independent live source verification; resource pickers use shared selectors with canonical manual-input pairs, and plain inputs are fine where no picker applies. Never implement a Search source with a crawler, embeddings, or a scheduled ACL build.

Everything below is for **ordinary knowledge-base connectors**. Setting `search: true` in metadata does not implement federated search; a provider serving both needs the live handlers and this ingestion path.

## Steps

1. Read the service's API docs (Context7 or WebFetch).
2. Pick the auth mode: **OAuth** if Sim already has an OAuth provider for the service, otherwise **API key**.
3. Create `meta.ts` (client-safe metadata) and the runtime module that spreads it.
4. Register it in both the client-safe meta registry and the server registry.

## Hard rule: no guessed response or document schemas

If the docs do not clearly show the list response, fetch response, pagination shape, or metadata fields, tell the user instead of guessing. Never invent document fields, pagination cursors, or tag mappings from unrelated endpoints. Instead: ask for sample responses, ask for test credentials to verify live payloads, implement only the documented parts, or leave the connector incomplete and say which fields remain unknown.

## Directory structure

```
apps/sim/connectors/{service}/
├── index.ts          # Barrel export (re-exports the runtime connector)
├── meta.ts           # ConnectorMeta — client-safe declarative metadata
└── {service}.ts      # ConnectorConfig — spreads the meta + adds runtime functions
```

The knowledge UI imports only `meta.ts`, which keeps runtime code (`input-validation.server` → `undici` → `node:net`) out of the client bundle.

- `meta.ts` exports `{service}ConnectorMeta: ConnectorMeta`. It imports only the icon from `@/components/icons`, `import type { ConnectorMeta } from '@/connectors/types'`, and pure-data constants. Never server or runtime code.
- `{service}.ts` exports `{service}Connector: ConnectorConfig`, imports `{service}ConnectorMeta` from `@/connectors/{service}/meta`, spreads it as the first property, and holds the runtime functions.

## Authentication

`ConnectorAuthConfig` in `apps/sim/connectors/types.ts` is a discriminated union: `oauth` takes `provider`, `requiredScopes`, and optional service-account/admin scopes; `apiKey` takes `label`, `placeholder`, and `optional`.

- **OAuth**: `provider` must match an `OAuthService` in `apps/sim/lib/oauth/types.ts`. The modal shows a credential picker and refreshes tokens.
- **API key**: the modal shows a password input. The key is encrypted at rest in the connector's `encryptedApiKey` column; the sync engine decrypts it and passes the raw token to `listDocuments`, `getDocument`, and `validateConfig`. Before writing one, read `references/api-key-connector.md`.

## `meta.ts` and runtime

```typescript
// meta.ts
import { {Service}Icon } from '@/components/icons'
import type { ConnectorMeta } from '@/connectors/types'

export const {service}ConnectorMeta: ConnectorMeta = {
  id: '{service}',
  name: '{Service}',
  description: 'Sync documents from {Service} into your knowledge base',
  version: '1.0.0',
  icon: {Service}Icon,
  auth: {
    mode: 'oauth',
    provider: '{service}',          // Must match OAuthService in lib/oauth/types.ts
    requiredScopes: ['read:...'],
  },
  configFields: [],                 // 'short-input' | 'dropdown' | 'selector'
  // tagDefinitions: [ ... ],
}
```

```typescript
// {service}.ts
import { createLogger } from '@sim/logger'
import { fetchWithRetry } from '@/lib/knowledge/documents/secure-fetch.server'
import { {service}ConnectorMeta } from '@/connectors/{service}/meta'
import type { ConnectorConfig, ExternalDocument, ExternalDocumentList } from '@/connectors/types'

const logger = createLogger('{Service}Connector')

export const {service}Connector: ConnectorConfig = {
  ...{service}ConnectorMeta,
  listDocuments: async (accessToken, sourceConfig, cursor) => {
    // Stubs with contentDeferred: true, or full documents if the list API returns content inline
    // Return { documents: ExternalDocument[], nextCursor?, hasMore }
  },
  getDocument: async (accessToken, sourceConfig, externalId) => {
    // Full document with contentDeferred: false — see What `getDocument` returns
  },
  validateConfig: async (accessToken, sourceConfig) => {
    // { valid: true } or { valid: false, error: 'message' }
  },
  mapTags: (metadata) => {
    // Keys matching tagDefinitions[].id
  },
}
```

## Config fields

The modal renders `short-input`, `dropdown`, and `selector` fields with no custom UI.

```typescript
{ id: 'domain', title: 'Domain', type: 'short-input', placeholder: 'yoursite.example.com', required: true }

{
  id: 'contentType',
  title: 'Content Type',
  type: 'dropdown',
  required: false,
  options: [
    { label: 'Pages only', id: 'page' },
    { label: 'All content', id: 'all' },
  ],
}
```

## Dynamic Selectors (Canonical Pairs)

Use `type: 'selector'` for a key declared in the browser-safe manifest `apps/sim/lib/selectors/manifest.ts`. Remote selectors run through the authorized `selectors.execute` server operation and a server attachment; connectors never call providers or resolve credentials in the browser. Use the `add-selector` skill when the key does not exist, and `validate-selector` to check it.

Each selector (basic mode) is paired with a manual `short-input` (advanced mode) through `canonicalParamId`; the user toggles between them, and on submit the modal keys the active value by `canonicalParamId`.

1. Every selector field has a canonical pair: a `short-input` (or `dropdown`) with the same `canonicalParamId` and `mode: 'advanced'`.
2. `required` is identical on both fields of a pair.
3. `canonicalParamId` is the key the connector reads from `sourceConfig` (`baseId`, `teamId`). The advanced field's `id` usually equals it; the block rule forbidding that does not apply to connectors.
4. `dependsOn` references the selector field's `id`, not the `canonicalParamId`. The modal clears dependents when either field of a parent pair changes.
5. Each projected dependency key is a `SelectorContextKey` the selector's manifest entry allows.

Before writing selector fields, read `references/selectors.md` (Airtable cascade, a selector depending on a plain `short-input`, how `dependsOn` maps to `SelectorContext`, common keys).

## ExternalDocument shape

```typescript
{
  externalId: string          // Source-specific unique ID
  title: string
  content: string             // Extracted plain text ('' if contentDeferred)
  contentDeferred?: boolean   // true = content fetched later via getDocument
  mimeType: 'text/plain'      // for a format the KB pipeline parses (PDF, Office), set `sourceFile` instead
  contentHash: string         // Change detection (metadata-based when deferred)
  sourceUrl?: string          // Full URL back to the original, never relative
  metadata?: Record<string, unknown>  // Source fields fed to mapTags
}
```

### What `getDocument` returns

The engine (`processDocOps` in `apps/sim/lib/knowledge/connectors/sync-primitives.ts`) treats each return value differently:

- **A full document** with non-empty `content` (or a `sourceFile`).
- **`markSkipped(stub, reason)`** (`@/connectors/utils`) when the document exists but is deliberately not indexed: empty body, binary or unsupported type, over the size cap. A new document becomes a visible skipped row; an indexed one keeps its last-known-good content. When the source content itself is now empty or unsupported, add `skippedExistingDisposition: 'replace'` so the stale indexed content is removed (`connectors/google-docs/google-docs.ts`, `connectors/onedrive/onedrive.ts`). Size-limit skips leave it off, as `connectors/box/box.ts` does.
- **`null`** only when the source says the document is gone (404, deleted, trashed). For a listed document the engine counts `null` as a failed hydration (`requireHydratedListedDocument` throws); the next reconciliation-safe listing removes it.
- **Throw** for every other failure.

Never return `content: ''` from `getDocument`: `hasIndexablePayload` fails, the stored hash never advances, and the document counts as `docsFailed` on every sync with no row explaining why. Copy `getDocument` in `apps/sim/connectors/github/github.ts` (`EMPTY_SKIP_REASON`, `BINARY_SKIP_REASON`, size skips).

### Cap every fetched body

Never call `.json()`, `.text()`, or `.arrayBuffer()` on a content response without a byte cap.

- **Files**: at listing, `stubOrSkipBySize(stub, size, CONNECTOR_MAX_FILE_BYTES)`; at fetch, `readBodyWithLimit(response, CONNECTOR_MAX_FILE_BYTES)` and throw `ConnectorFileTooLargeError` when it returns `null`; `getDocument` catches that and returns `markSkipped(stub, sizeLimitSkipReason(error.limitBytes))`. Copy `apps/sim/connectors/box/box.ts`.
- **JSON or text API bodies**: `readBodyWithLimit` then `JSON.parse` (`fetchDocContent` in `connectors/google-docs/google-docs.ts`), or `readResponseTextWithLimit` / `readResponseJsonWithLimit` from `@/lib/core/utils/stream-limits` (`connectors/otter/otter.ts`). A document assembled from many records (a thread, a transcript) is capped at `CONNECTOR_TEXT_DOCUMENT_MAX_BYTES` (`BoundedLines` in `connectors/slack/slack.ts`).

## Content Deferral

Use `contentDeferred: true` whenever content needs a per-document API call (download, export, blocks fetch): Google Drive, OneDrive, Dropbox, Notion, Confluence, Gmail, GitHub. `listDocuments` returns metadata stubs and the engine calls `getDocument` only for new or changed documents; downloading during listing can exhaust the sync task's time budget before any batch is saved. Skip deferral only when the list API already returns full content (Slack messages, Reddit posts, HubSpot notes).

**Content hash.** A deferred connector's `contentHash` is metadata-based, derivable from the list response alone: `{service}:{id}:{changeIndicator}`, where the indicator is `modifiedTime`, a git blob SHA, an API content hash (Dropbox `content_hash`), or a version number. Inline-content connectors may use `computeContentHash`. The hash must be identical from `listDocuments` and `getDocument`; build both from one stub function.

Before writing a deferred connector, read `references/content-deferral.md` (stub function, per-service hash examples, hydration over a listed stub, reference implementations).

## tagDefinitions and mapTags

```typescript
tagDefinitions: [
  { id: 'labels', displayName: 'Labels', fieldType: 'text' },
  { id: 'version', displayName: 'Version', fieldType: 'number' },
  { id: 'lastModified', displayName: 'Last Modified', fieldType: 'date' },
],
```

`id` is the semantic key `mapTags` returns; `fieldType` (`'text' | 'number' | 'date' | 'boolean'`) picks the slot pool. Slots are assigned at creation by `getNextAvailableSlot` (never hardcode slot names) and stored in `sourceConfig.tagSlotMapping`; tags the user unticks go to `sourceConfig.disabledTagIds`. `mapTags` is required when `tagDefinitions` is set, and its keys must match those ids:

```typescript
import { joinTagArray, parseTagDate } from '@/connectors/utils'

mapTags: (metadata: Record<string, unknown>): Record<string, unknown> => {
  const result: Record<string, unknown> = {}
  const labels = joinTagArray(metadata.labels)
  if (labels) result.labels = labels
  if (metadata.version != null) {
    const num = Number(metadata.version)
    if (!Number.isNaN(num)) result.version = num
  }
  const lastModified = parseTagDate(metadata.lastModified)
  if (lastModified) result.lastModified = lastModified
  return result
}
```

## `@/connectors/utils` helpers

- `htmlToPlainText(html)`: never index raw HTML.
- `computeContentHash(content)`: hash for inline-content connectors.
- `parseTagDate(value)`, `joinTagArray(value)`, `parseMultiValue(value)`: tag transforms.
- `markSkipped`, `stubOrSkipBySize`, `sizeLimitSkipReason`, `readBodyWithLimit`, `ConnectorFileTooLargeError`: skips and size caps.
- `parseOptionalUnlimitedSafeInteger(value, errorMessage)`: a `maxItems`-style cap where blank or `0` means unlimited. Call it in both `listDocuments` and `validateConfig` (`connectors/otter/otter.ts`, `maxConversations`).
- `takeIndexableWithinCap(items, isSkipped, max, alreadyIndexed)`: apply that cap so skipped stubs don't use it up.

## External calls: `fetchWithRetry`

Every external call uses `fetchWithRetry` from `@/lib/knowledge/documents/secure-fetch.server` (backoff on 429/502/503/504, returns a standard `Response`). It does not validate the host, so use `secureFetchWithRetry` for user-controlled hosts. `listDocuments` and `getDocument` use the defaults; `validateConfig` passes `VALIDATE_RETRY_OPTIONS` from `@/lib/knowledge/documents/utils` to cap the wait at ~7s, threaded through any helper it calls.

```typescript
const response = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${accessToken}` } })
const checked = await fetchWithRetry(url, { ... }, VALIDATE_RETRY_OPTIONS) // validateConfig
```

`validateConfig` checks every required and optional field (numeric caps included), then makes one lightweight call to prove the source is reachable.

## Capped or incomplete listings: `syncContext.listingCapped`

The engine tombstones documents absent from a reconciliation-safe listing and hard-deletes them when the next one still omits them, so a truncated listing without a flag eventually deletes every real document beyond the cap. A listing is unsafe when `syncContext.listingCapped`, `syncContext.listingTruncated`, or `syncContext.reconciliationUnsafe` is set, when `ExternalDocumentList.reconciliationSafe` is `false` (required for offset or unstable pagination), or when `listingFailures` is non-null (`checkpoint.unsafe` in `lib/knowledge/connectors/listing-checkpoint.ts`).

```typescript
if (hitLimit && syncContext) {
  syncContext.listingCapped = true
}
```

- Set it when a user-configured cap truncates the listing while more documents exist.
- Set it when a thrown error skipped a still-present document during listing.
- Don't set it when the source is exhausted (deletions must still reconcile) or for intentional scope filters such as a date cutoff.

Leave `permissionScopedListing` unset unless the service docs state that a token's listing returns exactly what that user can read and the OAuth provider is a Credential Group provider (`apps/sim/connectors/permission-scoped-listing.test.ts` enforces the second). When set, list every cap field in `capFieldIds` (`connectors/asana/meta.ts`: `{ capFieldIds: ['maxTasks'] }`).

The sync engine (`lib/knowledge/connectors/sync-engine.ts`) is connector-agnostic; adding a connector never changes it.

## Icon

Reuse the service's icon in `apps/sim/components/icons.tsx` if one exists; otherwise ask the user for the SVG.

## Registering

The connector `id` is snake_case and the folder kebab-case (`id: 'google_drive'` in `connectors/google-drive/`); the registry key equals the `id` (`connectors/registry.test.ts`). Keep both registries alphabetical by id.

1. **Client-safe meta registry**, `apps/sim/connectors/registry.ts`: imports `meta.ts` only. Its keys define `ConnectorId`.

```typescript
import { {service}ConnectorMeta } from '@/connectors/{service}/meta'

const CONNECTOR_METAS = {
  {service_id}: {service}ConnectorMeta,
} satisfies ConnectorMetaRegistry
```

2. **Server registry**, `apps/sim/connectors/registry.server.ts`: the full connectors, used by the sync engine and knowledge API routes. Its `satisfies Record<ConnectorId, ConnectorConfig>` fails type-check when the two registries disagree.

```typescript
import { {service}Connector } from '@/connectors/{service}'

export const CONNECTOR_REGISTRY: ConnectorRegistry = {
  {service_id}: {service}Connector,
} satisfies Record<ConnectorId, ConnectorConfig>
```

## Reference implementations

- **OAuth + deferred**: `apps/sim/connectors/google-drive/google-drive.ts` (metadata hash, `orderBy` for deterministic pagination)
- **OAuth + deferred (blocks API)**: `apps/sim/connectors/notion/notion.ts`
- **OAuth + deferred (git)**: `apps/sim/connectors/github/github.ts` (blob SHA hash, tree listing)
- **OAuth + inline content**: `apps/sim/connectors/airtable/airtable.ts` (`listDocuments` and `getDocument` share `recordToDocument`)
- **OAuth + deferred + config fields**: `apps/sim/connectors/confluence/confluence.ts` (`mapTags`, label fetching)
- **API key**: `apps/sim/connectors/fireflies/fireflies.ts` (GraphQL, Bearer token; its errors arrive in the body, so one `retryWithExponentialBackoff` layer over `scopedOutboundFetch` replaces `fetchWithRetry`)

When it is built, audit it with the `validate-connector` skill.
