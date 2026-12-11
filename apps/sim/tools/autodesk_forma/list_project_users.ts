import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_OAUTH,
} from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  PROJECT_USER_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
  FORMA_REGION_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListProjectUsersParams,
  AutodeskFormaListProjectUsersResponse,
} from '@/tools/autodesk_forma/types'
import {
  adminHeaders,
  formaProjectUrl,
  joinList,
  mapPagination,
  mapProjectUser,
  nextOffset,
  optionalNumber,
  pageResults,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListProjectUsersTool: ToolConfig<
  AutodeskFormaListProjectUsersParams,
  AutodeskFormaListProjectUsersResponse
> = {
  id: 'autodesk_forma_list_project_users',
  name: 'Autodesk Forma List Project Users',
  description:
    'List the members of an Autodesk Construction Cloud project, with their Autodesk IDs, companies, roles, and access levels.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
    ...FORMA_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'User name to match',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address to match',
    },
    filterTextMatch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How Name and Email match: contains (default), startsWith, endsWith, or equals',
    },
    userStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated statuses: active, pending, deleted (default active and pending)',
    },
    companyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated company IDs',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sort fields with asc or desc (e.g., "name asc", "addedOn desc")',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum users to return, 1-200 (default 20)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(formaProjectUrl('/construction/admin/v1', params.projectId, '/users'), {
        'filter[name]': params.name,
        'filter[email]': params.email,
        filterTextMatch: params.filterTextMatch,
        'filter[status]': joinList(params.userStatus),
        'filter[companyId]': joinList(params.companyId),
        sort: params.sort,
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      }),
    method: 'GET',
    headers: (params) => adminHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const users = pageResults(data).map(mapProjectUser)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { users, pagination, nextOffset: nextOffset(pagination, users.length) },
    }
  },

  outputs: {
    users: {
      type: 'array',
      description: 'Project members on this page',
      items: { type: 'object', properties: PROJECT_USER_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
