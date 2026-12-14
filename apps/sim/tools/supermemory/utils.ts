import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { UserFailure } from '@/lib/core/errors/user-failure'
import type { SupermemoryProfileMemory, SupermemorySearchResult } from '@/tools/supermemory/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * Base URL for the Supermemory API. Routes carry no version prefix.
 * @see https://supermemory.ai/docs/authentication
 */
export const SUPERMEMORY_API_BASE = 'https://api.supermemory.ai'

/** Documented namespace rule: letters, numbers, `-`, `_`, and `:`, up to 100 characters. */
const NAMESPACE_PATTERN = /^[a-zA-Z0-9_:-]{1,100}$/

export const supermemoryOAuth = {
  required: true,
  provider: 'supermemory',
  credentialKind: 'service-account',
} as const

export const supermemoryNamespaceParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Supermemory API key resolved from the selected credential',
  },
  namespace: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description:
      'Namespace that keeps one user or project apart from the rest, such as user_123. Letters, numbers, hyphens, underscores, and colons, up to 100 characters.',
  },
} as const satisfies ToolConfig['params']

/** Supermemory authenticates every request with an API key sent as a bearer token. */
export function supermemoryAuthHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
}

/** JSON request headers. An Agent tool with no credential selected reaches here with no key. */
export function supermemoryHeaders(accessToken: string | undefined): Record<string, string> {
  if (!accessToken) {
    throw new UserFailure('Select a Supermemory credential to run this tool')
  }
  return { ...supermemoryAuthHeaders(accessToken), 'Content-Type': 'application/json' }
}

/**
 * The URL of a namespace route. The namespace is checked against the documented pattern before it
 * becomes a path segment, so a value such as `../namespaces` cannot reach another route. Colons
 * separate the levels of a hierarchical namespace (`org:acme:user:john`) and are legal in a path,
 * so they go out as written rather than as `%3A`.
 */
export function supermemoryNamespaceUrl(
  namespace: unknown,
  route: 'document' | 'search' | 'profile'
): string {
  const value = typeof namespace === 'string' ? namespace.trim() : ''
  if (!NAMESPACE_PATTERN.test(value)) {
    throw new Error(
      'Namespace must be 1 to 100 letters, numbers, hyphens, underscores, or colons, such as user_123'
    )
  }
  const segment = safeUrlPathSegment(value, 'namespace').replace(/%3A/gi, ':')
  return `${SUPERMEMORY_API_BASE}/ns/${segment}/${route}`
}

/** The caller-defined document ID to send, or `undefined` when the field is blank. */
export function supermemoryDocumentId(value: unknown): string | undefined {
  const id = typeof value === 'string' ? value.trim() : ''
  return id || undefined
}

/**
 * Reads `metadata` from a block's JSON field (a string) or an agent's object. Supermemory checks
 * the value types itself and names the offending key when it rejects one.
 */
export function parseSupermemoryMetadata(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error('Metadata must be a JSON object, such as {"source": "slack"}')
    }
  }
  const metadata = toRecordOrNull(parsed)
  if (!metadata) {
    throw new Error('Metadata must be a JSON object, such as {"source": "slack"}')
  }
  return Object.keys(metadata).length > 0 ? metadata : undefined
}

/** Maps one documented search result; `memory` and `chunk` are each absent for the other kind. */
export function mapSupermemorySearchResult(value: unknown): SupermemorySearchResult {
  const result = toRecord(value)
  const system = toRecord(result.system)
  return {
    id: toStringOrNull(result.id) ?? '',
    memory: toStringOrNull(result.memory),
    chunk: toStringOrNull(result.chunk),
    similarity: toNumberOrNull(result.similarity) ?? 0,
    metadata: toRecord(result.metadata),
    isLatest: toBooleanOrNull(result.isLatest) ?? false,
    isInference: toBooleanOrNull(result.isInference) ?? false,
    system: {
      createdAt: toStringOrNull(system.createdAt),
      updatedAt: toStringOrNull(system.updatedAt) ?? '',
    },
  }
}

/** Maps a documented profile section: a list of `{ id, memory }` entries. */
export function mapSupermemoryProfileMemories(value: unknown): SupermemoryProfileMemory[] {
  return toArray(value).map((entry) => {
    const memory = toRecord(entry)
    return { id: toStringOrNull(memory.id) ?? '', memory: toStringOrNull(memory.memory) ?? '' }
  })
}

/** Maps the documented `buckets` object: bucket name to its profile entries. */
export function mapSupermemoryProfileBuckets(
  value: unknown
): Record<string, SupermemoryProfileMemory[]> {
  return Object.fromEntries(
    Object.entries(toRecord(value)).map(([bucket, entries]) => [
      bucket,
      mapSupermemoryProfileMemories(entries),
    ])
  )
}
