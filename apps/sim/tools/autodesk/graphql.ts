/**
 * Shared plumbing for the Autodesk GraphQL tools (AEC Data Model and Manufacturing Data Model):
 * request headers, the response envelope, cursor pagination, and the custom-query tool.
 *
 * Both APIs answer through one POST endpoint with `{ query, variables }`, route by a `region`
 * header, and page with `pagination: { cursor, limit }` → `pagination { cursor pageSize }`, where
 * `cursor` is `null` on the last page. Client-safe: no server-only imports.
 *
 * @see https://aps.autodesk.com/en/docs/aecdatamodel/v1/reference/graphqlendpoint
 * @see https://aps.autodesk.com/en/docs/mfgdataapi/v3/reference/graphqlendpoint
 */

import { isRecordLike, toRecordOrNull } from '@sim/utils/object'
import { isPayloadSizeLimitError, readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import {
  type AutodeskRegion,
  autodeskHeaders,
  formatAutodeskError,
  redactAutodeskSecrets,
} from '@/tools/autodesk/shared'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'

type ToolParam = ToolConfig['params'][string]

/** Headers for an Autodesk GraphQL call: bearer auth, JSON body, and the `region` header. */
export function autodeskGraphQlHeaders(
  accessToken: string,
  region: AutodeskRegion
): Record<string, string> {
  return autodeskHeaders({
    accessToken,
    region,
    regionHeader: 'region',
    contentType: 'application/json',
  })
}

const MAX_REPORTED_ERRORS = 3
const MAX_GRAPHQL_RESPONSE_BYTES = 10 * 1024 * 1024
const MAX_ERROR_LENGTH = 500

/** The `message` of each entry in a GraphQL `errors` array, first few only. */
function graphQlErrorMessages(errors: unknown[]): string[] {
  return errors
    .map((entry) =>
      isRecordLike(entry) && typeof entry.message === 'string' ? entry.message.trim() : ''
    )
    .filter(Boolean)
    .slice(0, MAX_REPORTED_ERRORS)
}

export interface AutodeskGraphQlResult {
  data: Record<string, unknown>
  extensions: Record<string, unknown> | null
}

/**
 * Reads the `data` of an Autodesk GraphQL response, failing on any non-empty `errors` array
 * whatever the HTTP status: Autodesk does not document whether resolver errors come back as 200
 * with partial `data`, so a partial answer is never passed off as a complete one. `hint` may add
 * guidance for a recognizable failure (for example, an AEC hub that was never activated).
 */
export async function readAutodeskGraphQl(
  response: Response,
  hint?: (message: string) => string | undefined
): Promise<AutodeskGraphQlResult> {
  let text: string
  try {
    text = await readResponseTextWithLimit(response, {
      maxBytes: MAX_GRAPHQL_RESPONSE_BYTES,
      label: 'Autodesk GraphQL response',
    })
  } catch (error) {
    if (isPayloadSizeLimitError(error)) {
      throw new Error(
        'Autodesk GraphQL response is larger than 10 MB. Request fewer fields or a smaller page.'
      )
    }
    throw error
  }
  let payload: unknown
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    throw new Error(formatAutodeskError(response.status, text))
  }

  if (!response.ok) throw new Error(formatAutodeskError(response.status, payload))
  if (!isRecordLike(payload)) throw new Error('Autodesk GraphQL response was not a JSON object')

  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    const messages = graphQlErrorMessages(payload.errors)
    const message = redactAutodeskSecrets(
      messages.length > 0 ? messages.join('; ') : 'Unknown GraphQL error'
    ).slice(0, MAX_ERROR_LENGTH)
    const extra = hint?.(message)
    throw new Error(
      `Autodesk GraphQL error: ${extra ? `${message.replace(/[.\s]+$/, '')}. ${extra}` : message}`
    )
  }

  if (!isRecordLike(payload.data)) throw new Error('Autodesk GraphQL response has no data')
  return {
    data: payload.data,
    extensions: toRecordOrNull(payload.extensions),
  }
}

/** The object at `data[field]`, or an error naming the missing field. */
export function requireGraphQlObject(
  data: Record<string, unknown>,
  field: string,
  notFound: string
): Record<string, unknown> {
  const value = data[field]
  if (!isRecordLike(value)) throw new Error(notFound)
  return value
}

export interface AutodeskPageInfo {
  nextCursor: string | null
  pageSize: number | null
}

/** Reads `pagination { cursor pageSize }`; `cursor` is `null` on the last page. */
function parseAutodeskPagination(value: unknown): AutodeskPageInfo {
  if (!isRecordLike(value)) return { nextCursor: null, pageSize: null }
  return {
    nextCursor: typeof value.cursor === 'string' && value.cursor ? value.cursor : null,
    pageSize: typeof value.pageSize === 'number' ? value.pageSize : null,
  }
}

/** The `results` array of a GraphQL list type, keeping only object entries. */
export function graphQlResults(value: unknown): Record<string, unknown>[] {
  if (!isRecordLike(value) || !Array.isArray(value.results)) return []
  return value.results.filter(isRecordLike)
}

/** The `results` and `pagination` of a GraphQL list type such as `Hubs`. */
export function graphQlList(value: unknown): AutodeskPageInfo & {
  results: Record<string, unknown>[]
} {
  return {
    results: graphQlResults(value),
    ...parseAutodeskPagination(isRecordLike(value) ? value.pagination : null),
  }
}

/** A string field, or `null`. */
export function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** A number field, or `null`. */
export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** A boolean field, or `null`. */
export function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/** The object at `value[key]`, or `null`. */
export function obj(value: unknown, key: string): Record<string, unknown> | null {
  if (!isRecordLike(value)) return null
  const nested = value[key]
  return toRecordOrNull(nested)
}

/** The `value` of a MFG `Property` such as `name { value }`, as a string. */
export function propertyText(value: unknown): string | null {
  if (!isRecordLike(value)) return null
  const inner = value.value
  if (typeof inner === 'string') return inner
  if (typeof inner === 'number' || typeof inner === 'boolean') return String(inner)
  return null
}

/**
 * A validated page size, or `undefined` when unset. `max` is the documented ceiling; where
 * Autodesk documents none, the API enforces its own.
 */
export function pageLimit(value: unknown, field: string, max?: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const limit = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(limit) || limit < 1 || (max !== undefined && limit > max)) {
    throw new Error(
      max === undefined
        ? `${field} must be a positive whole number`
        : `${field} must be a whole number between 1 and ${max}`
    )
  }
  return limit
}

/** A `PaginationInput` from a cursor and limit, or `undefined` when neither is set. */
export function paginationInput(
  cursor: unknown,
  limit: number | undefined
): { cursor?: string; limit?: number } | undefined {
  const trimmed = typeof cursor === 'string' ? cursor.trim() : ''
  if (!trimmed && limit === undefined) return undefined
  return {
    ...(trimmed ? { cursor: trimmed } : {}),
    ...(limit !== undefined ? { limit } : {}),
  }
}

/** A required ID, trimmed. */
export function requiredId(value: unknown, label: string): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id) throw new Error(`${label} is required`)
  return id
}

/** An optional string, trimmed; blank is `undefined`. */
export function optionalText(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : ''
  return text || undefined
}

/** GraphQL `variables`: a JSON object, a JSON string of one, or unset. */
function parseGraphQlVariables(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null || value === '') return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error('Variables must be a JSON object')
    }
  }
  if (!isRecordLike(parsed) || Array.isArray(parsed)) {
    throw new Error('Variables must be a JSON object')
  }
  return parsed
}

/** Output schema shared by every list tool's pagination fields. */
export const PAGINATION_OUTPUTS = {
  nextCursor: {
    type: 'string',
    description: 'Cursor for the next page; null on the last page',
    nullable: true,
  },
  pageSize: {
    type: 'number',
    description: 'Number of results Autodesk reports for this page',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>

/** The cursor param every list tool takes. */
export const CURSOR_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: 'Cursor from a previous page (its nextCursor) to continue from',
} as const satisfies ToolParam

/** A page-size param with its own description (the documented range). */
export function limitParam(description: string) {
  return {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description,
  } as const satisfies ToolParam
}

/** Params of a custom-query tool. */
export const CUSTOM_QUERY_PARAMS = {
  query: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'GraphQL document to run, e.g. query { hubs { results { id name } } }',
  },
  variables: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'GraphQL variables as a JSON object',
  },
} as const satisfies Record<string, ToolParam>

/** The request body of a custom-query tool. */
export function customQueryBody(params: { query: string; variables?: unknown }) {
  const query = typeof params.query === 'string' ? params.query.trim() : ''
  if (!query) throw new Error('Query is required')
  return { query, variables: parseGraphQlVariables(params.variables) }
}

/** The output of a custom-query tool: `data`, plus the point cost when Autodesk reports one. */
export function customQueryOutput(result: AutodeskGraphQlResult) {
  return {
    data: result.data,
    pointValue: num(obj(result.extensions, 'pointValue')?.requestedQueryPointValue),
  }
}

export const CUSTOM_QUERY_OUTPUTS = {
  data: {
    type: 'json',
    description: 'The GraphQL `data` object; its shape follows the query',
  },
  pointValue: {
    type: 'number',
    description:
      'Rate-limit points the query cost (extensions.pointValue.requestedQueryPointValue), when reported',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>
