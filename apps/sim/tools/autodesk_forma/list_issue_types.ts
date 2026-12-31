import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  ISSUE_TYPE_PROPERTIES,
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ISSUES_REGION_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListIssueTypesParams,
  AutodeskFormaListIssueTypesResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  issuesHeaders,
  mapIssueType,
  mapPagination,
  nextOffset,
  optionalBoolean,
  optionalNumber,
  pageResults,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListIssueTypesTool: ToolConfig<
  AutodeskFormaListIssueTypesParams,
  AutodeskFormaListIssueTypesResponse
> = {
  id: 'autodesk_forma_list_issue_types',
  name: 'Autodesk Forma List Issue Types',
  description:
    'List the issue types (categories in the ACC UI) of an Autodesk Construction Cloud project, with their subtypes, whose IDs are needed to create issues.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    includeSubtypes: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include each type subtypes (default true)',
    },
    isActive: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return only active (true) or only inactive (false) types; both when unset',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum issue types to return',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(formaProjectUrl('/construction/issues/v1', params.projectId, '/issue-types'), {
        include: optionalBoolean(params.includeSubtypes) === false ? undefined : 'subtypes',
        'filter[isActive]': optionalBoolean(params.isActive),
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      }),
    method: 'GET',
    headers: (params) => issuesHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const issueTypes = pageResults(data).map(mapIssueType)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { issueTypes, pagination, nextOffset: nextOffset(pagination, issueTypes.length) },
    }
  },

  outputs: {
    issueTypes: {
      type: 'array',
      description: 'Issue types on this page',
      items: { type: 'object', properties: ISSUE_TYPE_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
