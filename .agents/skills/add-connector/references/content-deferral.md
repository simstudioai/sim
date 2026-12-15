# Deferred-content implementation

Detail for the add-connector SKILL.md section Content Deferral. The `contentHash` must be identical whether produced by `listDocuments` (stub) or `getDocument` (full doc); both should use the same stub function to guarantee this.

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
  const files = (await response.json()).files
  const documents = files.map(fileToStub)
  return { documents, nextCursor, hasMore }
}

// 3. getDocument fetches content and returns full doc with SAME contentHash
getDocument: async (accessToken, sourceConfig, externalId) => {
  const metadata = await fetchWithRetry(metadataUrl, { ... })
  // null only for a confirmed deletion; any other failure throws
  if (metadata.status === 404) return null
  if (!metadata.ok) throw new Error(`Metadata fetch failed: ${metadata.status}`)
  const file = await metadata.json()
  if (file.trashed) return null

  // Let content-fetch errors propagate so the engine records a failed hydration
  const content = await fetchContent(accessToken, file)
  const stub = fileToStub(file)
  return { ...stub, content, contentDeferred: false }
}
```

## Reference Implementations

- **Google Drive**: `apps/sim/connectors/google-drive/google-drive.ts` — file download/export with `modifiedTime` hash
- **GitHub**: `apps/sim/connectors/github/github.ts` — git blob SHA hash
- **Notion**: `apps/sim/connectors/notion/notion.ts` — blocks API with `last_edited_time` hash
- **Confluence**: `apps/sim/connectors/confluence/confluence.ts` — version number hash
