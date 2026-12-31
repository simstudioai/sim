import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  COMMENT_PROPERTIES,
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ISSUES_REGION_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListIssueCommentsParams,
  AutodeskFormaListIssueCommentsResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaPathId,
  formaProjectUrl,
  issuesHeaders,
  mapComment,
  mapPagination,
  nextOffset,
  optionalNumber,
  pageResults,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListIssueCommentsTool: ToolConfig<
  AutodeskFormaListIssueCommentsParams,
  AutodeskFormaListIssueCommentsResponse
> = {
  id: 'autodesk_forma_list_issue_comments',
  name: 'Autodesk Forma List Issue Comments',
  description: 'List the comments on an Autodesk Construction Cloud issue.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    issueId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue ID',
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort field, "-" prefix for descending (e.g., "-createdAt")',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum comments to return',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(
        formaProjectUrl(
          '/construction/issues/v1',
          params.projectId,
          `/issues/${formaPathId(params.issueId, 'Issue ID')}/comments`
        ),
        {
          sortBy: params.sortBy,
          limit: optionalNumber(params.limit, 'Limit'),
          offset: optionalNumber(params.offset, 'Offset'),
        }
      ),
    method: 'GET',
    headers: (params) => issuesHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const comments = pageResults(data).map(mapComment)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { comments, pagination, nextOffset: nextOffset(pagination, comments.length) },
    }
  },

  outputs: {
    comments: {
      type: 'array',
      description: 'Comments on this page',
      items: { type: 'object', properties: COMMENT_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
