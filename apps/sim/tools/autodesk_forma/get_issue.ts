import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_REGION_PARAM,
  AUTODESK_USER_OAUTH,
} from '@/tools/autodesk/shared'
import { ISSUE_OUTPUT } from '@/tools/autodesk_forma/outputs'
import { FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaIssueParams,
  AutodeskFormaIssueResponse,
} from '@/tools/autodesk_forma/types'
import { formaPathId, formaProjectUrl, issuesHeaders, mapIssue } from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaGetIssueTool: ToolConfig<
  AutodeskFormaIssueParams,
  AutodeskFormaIssueResponse
> = {
  id: 'autodesk_forma_get_issue',
  name: 'Autodesk Forma Get Issue',
  description: 'Get one issue in an Autodesk Construction Cloud project.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: AUTODESK_REGION_PARAM,
    ...FORMA_PROJECT_PARAMS,
    issueId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue ID (UUID)',
    },
  },

  request: {
    url: (params) =>
      formaProjectUrl(
        '/construction/issues/v1',
        params.projectId,
        `/issues/${formaPathId(params.issueId, 'Issue ID')}`
      ),
    method: 'GET',
    headers: (params) => issuesHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: { issue: mapIssue(data) } }
  },

  outputs: {
    issue: ISSUE_OUTPUT,
  },
}
