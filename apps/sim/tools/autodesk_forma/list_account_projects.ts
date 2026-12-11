import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_OAUTH,
  autodeskApiUrl,
} from '@/tools/autodesk/shared'
import {
  ACCOUNT_PROJECT_PROPERTIES,
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_HUB_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_REGION_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListAccountProjectsParams,
  AutodeskFormaListAccountProjectsResponse,
} from '@/tools/autodesk_forma/types'
import {
  adminHeaders,
  joinList,
  mapAccountProject,
  mapPagination,
  nextOffset,
  optionalNumber,
  pageResults,
  toFormaAccountId,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListAccountProjectsTool: ToolConfig<
  AutodeskFormaListAccountProjectsParams,
  AutodeskFormaListAccountProjectsResponse
> = {
  id: 'autodesk_forma_list_account_projects',
  name: 'Autodesk Forma List Account Projects',
  description:
    'List the projects in an Autodesk Construction Cloud or BIM 360 account, with filters and paging.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
    ...FORMA_REGION_PARAMS,
    ...FORMA_HUB_PARAMS,
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project name to match (how it matches is set by Name Match)',
    },
    filterTextMatch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How Name matches: contains (default), startsWith, endsWith, or equals',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated statuses: active, archived, pending, pendingDelete, suspended',
    },
    platform: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated platforms: acc, bim360',
    },
    classification: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated classifications: production, template, component, sample',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sort fields with asc or desc (e.g., "name asc", "updatedAt desc"). Fields include name, startDate, endDate, type, status, jobNumber, createdAt, updatedAt',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum projects to return, 1-200 (default 20)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(
        autodeskApiUrl(
          `/construction/admin/v1/accounts/${encodeURIComponent(toFormaAccountId(params.hubId))}/projects`
        ),
        {
          'filter[name]': params.name,
          filterTextMatch: params.filterTextMatch,
          'filter[status]': joinList(params.status),
          'filter[platform]': joinList(params.platform),
          'filter[classification]': joinList(params.classification),
          sort: params.sort,
          limit: optionalNumber(params.limit, 'Limit'),
          offset: optionalNumber(params.offset, 'Offset'),
        }
      ),
    method: 'GET',
    headers: (params) => adminHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const projects = pageResults(data).map(mapAccountProject)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { projects, pagination, nextOffset: nextOffset(pagination, projects.length) },
    }
  },

  outputs: {
    projects: {
      type: 'array',
      description: 'Projects on this page',
      items: { type: 'object', properties: ACCOUNT_PROJECT_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
