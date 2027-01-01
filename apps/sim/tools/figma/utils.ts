import { isRecordLike } from '@sim/utils/object'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import { parseJsonParam } from '@/tools/shared/json-param'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig, ToolRetryConfig } from '@/tools/types'

const FIGMA_API_BASE = 'https://api.figma.com'

/** Figma tools authenticate with a saved access token, sent in the `X-Figma-Token` header. */
export const FIGMA_OAUTH = {
  required: true,
  provider: 'figma',
  credentialKind: 'service-account',
} as const

export const FIGMA_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Figma access token resolved from the selected credential',
  },
} as const satisfies ToolConfig['params']

export const FIGMA_FILE_KEY_PARAM = {
  fileKey: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description:
      'File key, the part after /file/ or /design/ in a Figma file URL (figma.com/design/{fileKey}/...). A branch key also works',
  },
} as const satisfies ToolConfig['params']

/** Figma reads the token from the `X-Figma-Token` header. */
export function figmaHeaders(params: { accessToken: string }): Record<string, string> {
  return { 'X-Figma-Token': params.accessToken.trim(), Accept: 'application/json' }
}

function figmaJsonHeaders(params: { accessToken: string }): Record<string, string> {
  return { ...figmaHeaders(params), 'Content-Type': 'application/json' }
}

const FIGMA_REDIRECT_POLICY = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: false,
} as const satisfies HttpRedirectPolicy

const FIGMA_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

/** The request of a tool that only reads, which is safe to repeat after a 429 or 5xx. */
export const FIGMA_READ = {
  method: 'GET',
  headers: figmaHeaders,
  redirectPolicy: () => FIGMA_REDIRECT_POLICY,
  retry: FIGMA_RETRY,
} as const

/** Headers and redirect handling of a tool that changes something. Writes are never retried. */
export const FIGMA_WRITE = {
  headers: figmaJsonHeaders,
  redirectPolicy: () => FIGMA_REDIRECT_POLICY,
} as const

/** An absolute Figma API URL; blank query values are left out. */
export function figmaUrl(
  path: string,
  query: Record<string, string | number | boolean | null | undefined> = {}
): string {
  const url = new URL(`${FIGMA_API_BASE}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/** A comma-separated list (plugin IDs) with the spaces people paste around commas removed. */
export function figmaList(value: unknown): string | undefined {
  return splitList(value).join(',') || undefined
}

/**
 * Comma-separated node IDs. Figma URLs write a node ID as `1-2` (`?node-id=1-2`) while the API
 * takes `1:2`, so the URL form is converted.
 */
export function figmaNodeIds(value: unknown): string | undefined {
  const ids = splitList(typeof value === 'number' ? String(value) : value).map((id) =>
    /^\d+-\d+$/.test(id) ? id.replace('-', ':') : id
  )
  return ids.join(',') || undefined
}

/** An optional whole number from a tool param, refusing anything outside `[min, max]`. */
export function figmaInteger(
  value: unknown,
  name: string,
  bounds: { min?: number; max?: number } = {}
): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must be a whole number`)
  if (bounds.min !== undefined && parsed < bounds.min) {
    throw new Error(`${name} must be ${bounds.min} or more`)
  }
  if (bounds.max !== undefined && parsed > bounds.max) {
    throw new Error(`${name} must be ${bounds.max} or less`)
  }
  return parsed
}

/**
 * An optional version ID from a tool param, kept as its decimal text: Figma version IDs can exceed
 * `Number.MAX_SAFE_INTEGER`, so converting them to a number could change them.
 */
export function figmaVersionId(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined
  const id = String(value).trim()
  if (id === '') return undefined
  if (!/^\d+$/.test(id)) throw new Error(`${name} must be a version ID (digits only)`)
  return id
}

/** A JSON array param, given as an array or as its JSON text. Blank is undefined. */
export function figmaJsonArray(value: unknown, name: string): unknown[] | undefined {
  const parsed = parseJsonParam(value, name)
  if (parsed === undefined) return undefined
  if (!Array.isArray(parsed)) throw new Error(`${name} must be a JSON array`)
  return parsed
}

export const FIGMA_TEAM_ID_PARAM = {
  teamId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description:
      'Team ID, the number after /team/ in the URL of the team page in Figma (figma.com/files/.../team/{teamId})',
  },
} as const satisfies ToolConfig['params']

export const FIGMA_LIBRARY_PAGE_PARAMS = {
  pageSize: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page (default 30)',
  },
  after: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Cursor from the previous page (cursor.after) to get the next page',
  },
  before: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Cursor (cursor.before) to get the previous page. Cannot be combined with after',
  },
} as const satisfies ToolConfig['params']

/** The page query of a team library list; `after` and `before` exclude each other. */
export function figmaLibraryPage(
  params: { pageSize?: number; after?: number; before?: number },
  maxPageSize?: number
) {
  const after = figmaInteger(params.after, 'after')
  const before = figmaInteger(params.before, 'before')
  if (after !== undefined && before !== undefined) {
    throw new Error('Use either after or before, not both')
  }
  return {
    page_size: figmaInteger(params.pageSize, 'pageSize', { min: 1, max: maxPageSize }),
    after,
    before,
  }
}

function devResourceText(entry: Record<string, unknown>, keys: string[], name: string): string {
  for (const key of keys) {
    const value = entry[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  throw new Error(`Each dev resource needs ${name}`)
}

/** The `dev_resources` body of a create: each entry needs name, url, fileKey and nodeId. */
export function figmaDevResourcesToCreate(value: unknown) {
  const entries = figmaJsonArray(value, 'devResources')
  if (!entries || entries.length === 0) throw new Error('devResources must list at least one')
  return entries.map((item) => {
    if (!isRecordLike(item)) throw new Error('Each dev resource must be an object')
    return {
      name: devResourceText(item, ['name'], 'name'),
      url: devResourceText(item, ['url'], 'url'),
      file_key: devResourceText(item, ['fileKey', 'file_key'], 'fileKey'),
      node_id: devResourceText(item, ['nodeId', 'node_id'], 'nodeId'),
    }
  })
}

/** The `dev_resources` body of an update: each entry needs an id, plus a new name and/or url. */
export function figmaDevResourcesToUpdate(value: unknown) {
  const entries = figmaJsonArray(value, 'devResources')
  if (!entries || entries.length === 0) throw new Error('devResources must list at least one')
  return entries.map((item) => {
    if (!isRecordLike(item)) throw new Error('Each dev resource must be an object')
    const name = typeof item.name === 'string' ? item.name : undefined
    const url = typeof item.url === 'string' ? item.url : undefined
    if (name === undefined && url === undefined) {
      throw new Error('Each dev resource to update needs a new name or url')
    }
    return {
      id: devResourceText(item, ['id'], 'id'),
      ...(name === undefined ? {} : { name }),
      ...(url === undefined ? {} : { url }),
    }
  })
}

const WEBHOOK_EVENTS = new Set([
  'FILE_UPDATE',
  'FILE_VERSION_UPDATE',
  'FILE_DELETE',
  'LIBRARY_PUBLISH',
  'FILE_COMMENT',
  'DEV_MODE_STATUS_UPDATE',
])
const WEBHOOK_STATUSES = new Set(['ACTIVE', 'PAUSED'])
const WEBHOOK_CONTEXTS = new Set(['team', 'project', 'file'])

/** An optional value from a fixed set, matched without regard to case and sent in `letterCase`. */
export function figmaOneOf(
  value: unknown,
  allowed: Set<string>,
  name: string,
  letterCase: 'upper' | 'lower'
): string | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const text = String(value).trim()
  const normalized = letterCase === 'upper' ? text.toUpperCase() : text.toLowerCase()
  if (!allowed.has(normalized)) {
    throw new Error(`${name} must be one of ${[...allowed].join(', ')}`)
  }
  return normalized
}

export const figmaWebhookEvent = (value: unknown) =>
  figmaOneOf(value, WEBHOOK_EVENTS, 'eventType', 'upper')
export const figmaWebhookStatus = (value: unknown) =>
  figmaOneOf(value, WEBHOOK_STATUSES, 'status', 'upper')
export const figmaWebhookContext = (value: unknown) =>
  figmaOneOf(value, WEBHOOK_CONTEXTS, 'context', 'lower')

const LIBRARY_ASSET_TYPES = new Set(['component', 'style', 'variable'])

/** The asset type of a library analytics request: component, style or variable. */
export function figmaLibraryAssetType(value: unknown): string {
  const assetType = figmaOneOf(value, LIBRARY_ASSET_TYPES, 'assetType', 'lower')
  if (!assetType) throw new Error('assetType must be one of component, style, variable')
  return assetType
}

/**
 * The `group_by` value of a library analytics request. `asset` is the asset type itself
 * (component, style or variable); the other dimension is `team` for actions and `file` for usages.
 */
export function figmaLibraryGroupBy(value: unknown, assetType: string, other: 'team' | 'file') {
  const groupBy = String(value ?? '')
    .trim()
    .toLowerCase()
  if (groupBy === 'asset' || groupBy === assetType) return assetType
  if (groupBy === other) return other
  throw new Error(`groupBy must be asset or ${other}`)
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function figmaDate(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const date = String(value).trim()
  if (!ISO_DATE.test(date)) throw new Error(`${name} must be a date like 2026-01-31`)
  return date
}
