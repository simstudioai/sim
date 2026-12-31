import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  ROOT_CAUSE_CATEGORY_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ISSUES_REGION_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListRootCausesParams,
  AutodeskFormaListRootCausesResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  issuesHeaders,
  mapPagination,
  mapRootCauseCategory,
  nextOffset,
  optionalNumber,
  pageResults,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListIssueRootCausesTool: ToolConfig<
  AutodeskFormaListRootCausesParams,
  AutodeskFormaListRootCausesResponse
> = {
  id: 'autodesk_forma_list_issue_root_causes',
  name: 'Autodesk Forma List Issue Root Causes',
  description:
    'List the issue root cause categories of an Autodesk Construction Cloud project with the root causes in each.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum root cause categories to return',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(
        formaProjectUrl(
          '/construction/issues/v1',
          params.projectId,
          '/issue-root-cause-categories'
        ),
        {
          include: 'rootcauses',
          limit: optionalNumber(params.limit, 'Limit'),
          offset: optionalNumber(params.offset, 'Offset'),
        }
      ),
    method: 'GET',
    headers: (params) => issuesHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const rootCauseCategories = pageResults(data).map(mapRootCauseCategory)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: {
        rootCauseCategories,
        pagination,
        nextOffset: nextOffset(pagination, rootCauseCategories.length),
      },
    }
  },

  outputs: {
    rootCauseCategories: {
      type: 'array',
      description: 'Root cause categories on this page',
      items: { type: 'object', properties: ROOT_CAUSE_CATEGORY_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
