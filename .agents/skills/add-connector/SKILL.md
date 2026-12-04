---
name: add-connector
description: Add or update a Sim knowledge base connector for syncing documents from an external source, including auth mode, config fields, pagination, document mapping, tags, and registry wiring. Use when working in `apps/sim/connectors/{service}/` or adding a new external document source.
argument-hint: <service-name> [api-docs-url]
---

# Add Connector

## Choose the runtime first

For **Sim Search**, use the live provider workflow in [the federated Search developer guide](../../../apps/sim/lib/sim-search/live/README.md#adding-a-live-search-connector). Its browser-safe provider catalog owns provider IDs, API origins, credential aliases, and account modes; its typed runtime registry requires both search and read handlers. `ConnectorMeta` still owns logos and setup fields. Member mode has no admin resource filters; service mode needs independent live source verification. Never implement a Search source with a crawler, embeddings, or a scheduled ACL build, and `search: true` in metadata does not implement federated search. A provider serving both needs the live handlers and this ingestion path.

The rest of this skill covers ordinary knowledge-base connectors, which sync documents into a knowledge base.

## Layout and auth

Read the API docs first, and map only documented or live-verified fields: never guess list or document shapes, pagination cursors, or metadata. When a shape is unknown, ask for a sample or credentials, implement the documented part, or report what is missing.

`apps/sim/connectors/{service}/` holds `meta.ts` (`ConnectorMeta`), `{service}.ts` (`ConnectorConfig` spreading the meta first and adding the runtime functions), and `index.ts`. `meta.ts` imports only the icon, `import type` from `@/connectors/types`, and pure constants: the knowledge UI imports it, and runtime helpers pull `undici`/`node:net` into the client bundle. Register the runtime in `registry.server.ts` and the meta in the client-safe `registry.ts`.

Use `auth.mode: 'oauth'` when Sim already has an OAuth provider for the service (the sync engine refreshes tokens), otherwise `apiKey` (stored encrypted; connectors receive the raw token). Reuse the service's icon from `apps/sim/components/icons.tsx`, or ask the user for the SVG.

## Config fields

A `type: 'selector'` field uses a key from `apps/sim/lib/selectors/manifest.ts` (the `add-selector` skill adds one); selectors run server-side through `selectors.execute`.

- Every selector has an advanced twin (`short-input` or `dropdown`, `mode: 'advanced'`) with the same `canonicalParamId` and the same `required`.
- `canonicalParamId` is the key the connector reads from `sourceConfig`, and the advanced field's `id` usually equals it (unlike block subblocks, that is allowed here).
- `dependsOn` names the selector field's `id`, not the canonical id.

## Documents

- **Defer content** (`contentDeferred: true`) whenever content needs a per-document call: `listDocuments` returns metadata stubs and the engine calls `getDocument` only for new or changed documents. Downloading during listing can exhaust the sync's time budget before anything is saved. Inline-content APIs (Slack messages, HubSpot notes) don't defer.
- A deferred connector's `contentHash` comes from list metadata alone, as `{service}:{id}:{changeIndicator}` (modified time, blob SHA, provider content hash, version number). Build stubs in one function used by both `listDocuments` and `getDocument`, so the hash is identical in both. Inline-content connectors may use `computeContentHash`.
- `getDocument` returns `null` for a missing or trashed document and handles every document type `listDocuments` can produce.
- Convert HTML with `htmlToPlainText` before indexing (never raw HTML). In `mapTags`, return keys equal to the `tagDefinitions` ids, using `parseTagDate`, `joinTagArray`, and `parseMultiValue` from `@/connectors/utils`.
- `sourceUrl` is a full URL, not a path.
- Use `secureFetchWithRetry` (`@/lib/knowledge/documents/secure-fetch.server`) when the user chooses the host; `fetchWithRetry` does not validate it. Pass `VALIDATE_RETRY_OPTIONS` in `validateConfig`, including through any helper it calls, so a save waits about 7 seconds at most.

## Capped listings: `syncContext.listingCapped`

Anything absent from a reconciliation-safe listing is tombstoned and then hard-deleted on the next sync. So when `listDocuments` returns less than the full source set on a non-incremental sync, set `syncContext.listingCapped = true`:

- when a configured cap (`maxItems`) truncates the listing while more documents exist;
- when a thrown per-item error drops a document that still exists.

Don't set it when the source is genuinely exhausted, or for intentional scope filters such as a date cutoff: those documents should reconcile. Offset or unstable pagination returns `reconciliationSafe: false`. The unsafe conditions are computed in `lib/knowledge/connectors/listing-checkpoint.ts`.

## Reference implementations

- OAuth, deferred file download, `modifiedTime` hash, deterministic `orderBy`: `apps/sim/connectors/google-drive/google-drive.ts`
- Deferred block content: `apps/sim/connectors/notion/notion.ts`; git blob SHA: `apps/sim/connectors/github/github.ts`
- Inline content with a shared `recordToDocument`: `apps/sim/connectors/airtable/airtable.ts`
- Several config field types, `mapTags`, labels: `apps/sim/connectors/confluence/confluence.ts`
- API key (GraphQL, Bearer): `apps/sim/connectors/fireflies/fireflies.ts`
