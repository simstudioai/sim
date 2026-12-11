import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { ISSUE_OUTPUT } from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ISSUE_FIELD_PARAMS,
  FORMA_ISSUES_REGION_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaCreateIssueParams,
  AutodeskFormaIssueResponse,
} from '@/tools/autodesk_forma/types'
import {
  buildIssueBody,
  formaProjectUrl,
  issuesHeaders,
  mapIssue,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaCreateIssueTool: ToolConfig<
  AutodeskFormaCreateIssueParams,
  AutodeskFormaIssueResponse
> = {
  id: 'autodesk_forma_create_issue',
  name: 'Autodesk Forma Create Issue',
  description:
    'Create an issue in an Autodesk Construction Cloud project. Needs a title, an issue subtype, and a status the user may set (Get My Issue Permissions lists them). Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue title (max 100 characters)',
    },
    issueSubtypeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Issue subtype ID: a subtypes[].id from List Issue Types (the type in the ACC UI)',
    },
    status: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Status: draft, open, pending, in_progress, in_review, completed, not_approved, in_dispute, or closed. Must be one of newIssue.permittedStatuses from Get My Issue Permissions',
    },
    ...FORMA_ISSUE_FIELD_PARAMS,
  },

  request: {
    url: (params) => formaProjectUrl('/construction/issues/v1', params.projectId, '/issues'),
    method: 'POST',
    headers: (params) => issuesHeaders(params, 'application/json'),
    body: (params) => {
      const body = buildIssueBody(params)
      if (!body.title) throw new Error('Title is required to create an issue')
      if (!body.issueSubtypeId) throw new Error('Issue subtype is required to create an issue')
      if (!body.status) throw new Error('Status is required to create an issue')
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: { issue: mapIssue(data) } }
  },

  outputs: {
    issue: ISSUE_OUTPUT,
  },
}
