import { DUO_PAGE_OUTPUTS } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoUserLinkParams, DuoUserListParams } from '@/tools/duo/types'
import {
  assertDuoSuccess,
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  duoPaging,
  duoText,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { OutputProperty, ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const USER_ID_PARAM = {
  userId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Duo user ID, starting with DU',
  },
} as const satisfies ToolConfig['params']

const PAGING_PARAMS = {
  limit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Records per page, 1 to 500 (default: 100)',
  },
  offset: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Offset to start from, taken from nextOffset of the previous page',
  },
} as const satisfies ToolConfig['params']

function userPath(params: { userId: string }, segment: string): string {
  return `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/${segment}`
}

interface DuoUserListDefinition {
  id: string
  name: string
  description: string
  /** Path under `/admin/v1/users/{userId}/`. */
  segment: string
  /** Output key holding the mapped records. */
  key: string
  itemsDescription: string
  properties: Record<string, OutputProperty>
  map: (record: Record<string, unknown>) => Record<string, unknown>
  /** Whether Duo pages the list; an unpaged list takes no limit or offset. Defaults to true. */
  paged?: boolean
}

/** Builds a tool listing one kind of record attached to a user. */
export function createDuoUserListTool(
  definition: DuoUserListDefinition
): ToolConfig<DuoUserListParams, ToolResponse> {
  const paged = definition.paged ?? true
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.DUO_ERRORS,
    oauth: DUO_OAUTH,
    params: { ...DUO_AUTH_PARAMS, ...USER_ID_PARAM, ...(paged ? PAGING_PARAMS : {}) },
    request: duoRequest('GET', (params) => ({
      path: userPath(params, definition.segment),
      ...(paged ? { query: duoPaging(params, 500) } : {}),
    })),
    transformResponse: async (response) => {
      const { items, nextOffset, totalObjects } = await readDuoPage(response)
      const records = items.map(definition.map)
      return {
        success: true,
        output: paged
          ? { [definition.key]: records, nextOffset, totalObjects }
          : { [definition.key]: records },
      }
    },
    outputs: {
      [definition.key]: {
        type: 'array',
        description: definition.itemsDescription,
        items: { type: 'object', properties: definition.properties },
      },
      ...(paged ? DUO_PAGE_OUTPUTS : {}),
    },
  }
}

type DuoUserLinkDefinition<K extends string> = {
  id: string
  name: string
  description: string
  /** Path under `/admin/v1/users/{userId}/`. */
  segment: string
  /** The param naming the record, which is also its output key. */
  idParam: K
  idDescription: string
  idOutputDescription: string
  /** Description of the `added` or `removed` output. */
  doneDescription: string
} & (
  | {
      action: 'add'
      /** Body field Duo takes the record's ID in. */
      bodyKey: string
    }
  | { action: 'remove' }
)

/**
 * Builds a tool attaching a phone, token, or group to a user (`add`), or detaching it (`remove`),
 * which leaves the record itself in Duo.
 */
export function createDuoUserLinkTool<K extends string>(
  definition: DuoUserLinkDefinition<K>
): ToolConfig<DuoUserLinkParams<K>, ToolResponse> {
  const { idParam, segment } = definition
  const doneKey = definition.action === 'add' ? 'added' : 'removed'
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.DUO_ERRORS,
    oauth: DUO_OAUTH,
    params: {
      ...DUO_AUTH_PARAMS,
      ...USER_ID_PARAM,
      [idParam]: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: definition.idDescription,
      },
    },
    request:
      definition.action === 'add'
        ? duoRequest('POST', (params: DuoUserLinkParams<K>) => ({
            path: userPath(params, segment),
            body: { [definition.bodyKey]: duoText(params[idParam], idParam) },
          }))
        : duoRequest('DELETE', (params: DuoUserLinkParams<K>) => ({
            path: `${userPath(params, segment)}/${safeUrlPathSegment(params[idParam], idParam)}`,
          })),
    transformResponse: async (response, params) => {
      await assertDuoSuccess(response)
      return {
        success: true,
        output: {
          [doneKey]: true,
          userId: params?.userId ?? null,
          [idParam]: params?.[idParam] ?? null,
        },
      }
    },
    outputs: {
      [doneKey]: { type: 'boolean', description: definition.doneDescription },
      userId: { type: 'string', description: 'User ID', nullable: true },
      [idParam]: { type: 'string', description: definition.idOutputDescription, nullable: true },
    },
  }
}
