import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  ISSUE_PROPERTIES,
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ISSUES_REGION_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListIssuesParams,
  AutodeskFormaListIssuesResponse,
} from '@/tools/autodesk_forma/types'
import {
  customAttributeFilters,
  formaProjectUrl,
  issuesHeaders,
  joinList,
  mapIssue,
  mapPagination,
  nextOffset,
  optionalBoolean,
  optionalNumber,
  pageResults,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

/** Comma-joined issue numbers for `filter[displayId]`. Throws on anything but whole numbers. */
function displayIdFilter(value: unknown): string | undefined {
  const ids = splitList(typeof value === 'number' ? String(value) : value)
  if (ids.some((id) => !/^\d+$/.test(id))) {
    throw new Error('Issue number must be a whole number or a comma-separated list of them')
  }
  return ids.length > 0 ? ids.join(',') : undefined
}

export const autodeskFormaListIssuesTool: ToolConfig<
  AutodeskFormaListIssuesParams,
  AutodeskFormaListIssuesResponse
> = {
  id: 'autodesk_forma_list_issues',
  name: 'Autodesk Forma List Issues',
  description:
    'List issues in an Autodesk Construction Cloud project, with filters, sorting, and offset paging.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated statuses: draft, open, pending, in_progress, in_review, completed, not_approved, in_dispute, closed',
    },
    issueTypeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated issue type IDs (categories in the ACC UI)',
    },
    issueSubtypeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated issue subtype IDs (types in the ACC UI)',
    },
    assignedTo: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated Autodesk IDs of assigned users, companies, or roles',
    },
    rootCauseId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated root cause IDs',
    },
    locationId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated LBS location IDs; matches only the location itself, not its sublocations',
    },
    subLocationId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated LBS location IDs; matches the location and its sublocations',
    },
    issueIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated issue IDs to return',
    },
    createdBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated Autodesk IDs of the users who created the issues',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Start date or range: YYYY-MM-DD, start..end, start.., or ..end. Comma-separate several',
    },
    closedAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Closed date or range: a date (YYYY-MM-DD) or timestamp (YYYY-MM-DDThh:mm:ss.sz), start..end, start.., or ..end',
    },
    placementLineageUrn: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated file lineage URNs: issues placed on those files (latest version; add @<version> to include that version and earlier ones)',
    },
    customAttributeFilters: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Custom attribute filters as a JSON object mapping an attribute definition ID to a value or a list of values, e.g. {"<definition id>": ["<list option id>"]}',
    },
    search: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Case-insensitive partial match on title, description, and display ID',
    },
    displayId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sequential issue number shown in ACC. Comma-separate several (e.g., "12,15")',
    },
    dueDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Due date or range: YYYY-MM-DD, start..end, start.., or ..end (e.g., 2026-03-01..2026-03-31). Comma-separate several',
    },
    createdAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Created date or range: a date (YYYY-MM-DD) or timestamp (YYYY-MM-DDThh:mm:ss.sz), start..end, start.., or ..end',
    },
    updatedAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Updated date or range: a date (YYYY-MM-DD) or timestamp (YYYY-MM-DDThh:mm:ss.sz), start..end, start.., or ..end',
    },
    deleted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return only deleted issues instead of active ones (default false)',
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sort fields, "-" prefix for descending (e.g., "-updatedAt", "dueDate,displayId"). Fields include createdAt, updatedAt, displayId, title, status, assignedTo, dueDate, startDate, closedAt, issueType, issueSubType',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum issues to return, 1-100 (default 100)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(formaProjectUrl('/construction/issues/v1', params.projectId, '/issues'), {
        'filter[status]': joinList(params.status),
        'filter[issueTypeId]': joinList(params.issueTypeId),
        'filter[issueSubtypeId]': joinList(params.issueSubtypeId),
        'filter[assignedTo]': joinList(params.assignedTo),
        'filter[rootCauseId]': joinList(params.rootCauseId),
        'filter[locationId]': joinList(params.locationId),
        'filter[subLocationId]': joinList(params.subLocationId),
        'filter[id]': joinList(params.issueIds),
        'filter[createdBy]': joinList(params.createdBy),
        'filter[startDate]': params.startDate,
        'filter[closedAt]': params.closedAt,
        'filter[placements.lineageUrn]': joinList(params.placementLineageUrn),
        ...customAttributeFilters(params.customAttributeFilters),
        'filter[search]': params.search,
        'filter[displayId]': displayIdFilter(params.displayId),
        'filter[dueDate]': params.dueDate,
        'filter[createdAt]': params.createdAt,
        'filter[updatedAt]': params.updatedAt,
        'filter[deleted]': optionalBoolean(params.deleted),
        sortBy: params.sortBy,
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      }),
    method: 'GET',
    headers: (params) => issuesHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const issues = pageResults(data).map(mapIssue)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { issues, pagination, nextOffset: nextOffset(pagination, issues.length) },
    }
  },

  outputs: {
    issues: {
      type: 'array',
      description: 'Issues on this page',
      items: { type: 'object', properties: ISSUE_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
