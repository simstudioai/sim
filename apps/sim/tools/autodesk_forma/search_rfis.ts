import { isRecordLike } from '@sim/utils/object'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  RFI_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import { FORMA_OFFSET_PARAMS, FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaSearchRfisParams,
  AutodeskFormaSearchRfisResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  mapPagination,
  mapRfi,
  nextOffset,
  optionalNumber,
  optionalString,
  pageResults,
  parseJsonValue,
  userApiHeaders,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

function buildSearchBody(params: AutodeskFormaSearchRfisParams): Record<string, unknown> {
  const extraFilter = parseJsonValue(params.filter, 'Filter')
  if (extraFilter !== undefined && !isRecordLike(extraFilter)) {
    throw new Error('Filter must be a JSON object')
  }
  const filter: Record<string, unknown> = { ...(extraFilter ?? {}) }
  for (const key of ['status', 'assignedTo', 'priority'] as const) {
    const values = splitList(params[key])
    if (values.length > 0) filter[key] = values
  }
  for (const key of ['dueDate', 'createdAt', 'updatedAt'] as const) {
    const value = optionalString(params[key])
    if (value !== undefined) filter[key] = value
  }

  const body: Record<string, unknown> = {}
  const limit = optionalNumber(params.limit, 'Limit')
  const offset = optionalNumber(params.offset, 'Offset')
  if (limit !== undefined) body.limit = limit
  if (offset !== undefined) body.offset = offset
  const search = optionalString(params.search)
  if (search) body.search = search
  const sortField = optionalString(params.sortField)
  if (sortField) {
    body.sort = [{ field: sortField, order: optionalString(params.sortOrder) ?? 'DESC' }]
  }
  if (Object.keys(filter).length > 0) body.filter = filter
  return body
}

export const autodeskFormaSearchRfisTool: ToolConfig<
  AutodeskFormaSearchRfisParams,
  AutodeskFormaSearchRfisResponse
> = {
  id: 'autodesk_forma_search_rfis',
  name: 'Autodesk Forma Search RFIs',
  description:
    'Search the RFIs in an Autodesk Construction Cloud project by text, status, assignee, priority, and dates. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_PROJECT_PARAMS,
    search: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text matched against the title, question, and official response',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated statuses: draft, submitted, open, answered, closed, void (US workflow) or openRev1, openRev2, answeredRev1, answeredManager (EU workflow)',
    },
    assignedTo: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated Autodesk IDs of assignees',
    },
    priority: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated priorities: High, Normal, Low',
    },
    dueDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Due date or range "start..end" (e.g., 2026-01-01T00:00:00.000Z..2026-01-31T23:59:59.999Z)',
    },
    createdAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Created timestamp range "start..end" (e.g., 2026-01-01T00:00:00.000Z..2026-01-31T23:59:59.999Z)',
    },
    updatedAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Updated timestamp range "start..end" (e.g., 2026-01-01T00:00:00.000Z..2026-01-31T23:59:59.999Z)',
    },
    filter: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'More filters as a JSON object in the API filter format, e.g. {"officialResponseStatus":["unanswered"],"costImpact":["Yes"],"discipline":["Structural"]}. The fields above override the same keys',
    },
    sortField: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sort field: createdAt, updatedAt, dueDate, closedAt, status, title, priority, customIdentifier, costImpact, scheduleImpact, discipline, category, reference, or location',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order: ASC or DESC (default DESC)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum RFIs to return, up to 200 (default 10)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) => formaProjectUrl('/construction/rfis/v3', params.projectId, '/search:rfis'),
    method: 'POST',
    headers: (params) => userApiHeaders(params, 'application/json'),
    body: buildSearchBody,
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const rfis = pageResults(data).map(mapRfi)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { rfis, pagination, nextOffset: nextOffset(pagination, rfis.length) },
    }
  },

  outputs: {
    rfis: {
      type: 'array',
      description: 'RFIs on this page',
      items: { type: 'object', properties: RFI_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
