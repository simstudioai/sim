# Deferred-content implementation

Detail for the add-connector SKILL.md section Content Deferral. `getDocument` return values (`markSkipped`, `null`, throw) and body caps are in SKILL.md under What `getDocument` returns. The `contentHash` must be identical whether produced by `listDocuments` (stub) or `getDocument` (full doc); both should use the same stub function to guarantee this.

## Content hash examples

Format: `{service}:{id}:{changeIndicator}`

```typescript
// Google Drive: modifiedTime changes on edit
contentHash: `gdrive:${file.id}:${file.modifiedTime ?? ''}`

// GitHub: blob SHA is a content-addressable hash
contentHash: `gitsha:${item.sha}`

// Dropbox: API provides content_hash
contentHash: `dropbox:${entry.id}:${entry.content_hash ?? entry.server_modified}`

// Confluence: version number increments on edit
contentHash: `confluence:${page.id}:${page.version?.number ?? page.version?.createdAt ?? ''}`
```

## Implementation Pattern

```typescript illustrative
// 1. Create a stub function (sync, no API calls)
function fileToStub(file: ServiceFile): ExternalDocument {
  return {
    externalId: file.id,
    title: file.name || 'Untitled',
    content: '',
    contentDeferred: true,
    mimeType: 'text/plain',
    sourceUrl: `https://service.com/file/${file.id}`,
    contentHash: `service:${file.id}:${file.modifiedTime ?? ''}`,
    metadata: { /* fields needed by mapTags */ },
  }
}

// 2. listDocuments returns stubs (fast, metadata only)
listDocuments: async (accessToken, sourceConfig, cursor) => {
  const response = await fetchWithRetry(listUrl, { ... })
  // fetchWithRetry returns non-retryable errors (e.g. 401, 404) instead of throwing
  if (!response.ok) throw new Error(`List failed: ${response.status}`)
  // Bounded read: readResponseJsonWithLimit from @/lib/core/utils/stream-limits (as google-chat.ts does)
  const { files } = await readResponseJsonWithLimit<ListResponse>(response, { maxBytes: MAX_LIST_RESPONSE_BYTES, label: 'list response' })
  const documents = files.map(fileToStub)
  return { documents, nextCursor, hasMore }
}

// 3. getDocument fetches content and returns full doc with SAME contentHash
getDocument: async (accessToken, sourceConfig, externalId) => {
  const metadata = await fetchWithRetry(metadataUrl, { ... })
  // null only for a confirmed deletion; any other failure throws
  if (metadata.status === 404) return null
  if (!metadata.ok) throw new Error(`Metadata fetch failed: ${metadata.status}`)
  const file = await readResponseJsonWithLimit<ServiceFile>(metadata, { maxBytes: MAX_LIST_RESPONSE_BYTES, label: 'metadata response' })
  if (file.trashed) return null

  const stub = fileToStub(file)
  // Let content-fetch errors propagate so the engine records a failed hydration
  const content = await fetchContent(accessToken, file) // reads under a byte cap
  if (!content.trim()) {
    // The source is now empty: withdraw any indexed copy
    return { ...markSkipped(stub, 'Document has no text content'), skippedExistingDisposition: 'replace' }
  }
  return { ...stub, content, contentDeferred: false }
}
```

## When the content endpoint has no metadata

If only the listing carries title, URL, or tag fields, `getDocument` may return just what the content endpoint gives. `mergeHydratedDocument` in `apps/sim/lib/knowledge/connectors/sync-primitives.ts` lays the hydrated document over the listed stub: an empty `title` and an undefined `sourceUrl` keep the stub's, and `metadata` is merged. `mimeType` and `contentHash` are taken from the hydrated document, so still set both (the listed hash, built the same way).

The same `syncContext` object is passed to `listDocuments` and `getDocument` within one sync run (`apps/sim/lib/knowledge/connectors/sync-engine.ts`), and it may hold a `Map`. To reuse listing fields at hydration, cache them there: `cacheHeader` / `readCachedHeader` in `apps/sim/connectors/fathom/fathom.ts`.

## Reference Implementations

- **Google Drive**: `apps/sim/connectors/google-drive/google-drive.ts` — file download/export with `modifiedTime` hash
- **GitHub**: `apps/sim/connectors/github/github.ts` — git blob SHA hash
- **Notion**: `apps/sim/connectors/notion/notion.ts` — blocks API with `last_edited_time` hash
- **Confluence**: `apps/sim/connectors/confluence/confluence.ts` — version number hash
