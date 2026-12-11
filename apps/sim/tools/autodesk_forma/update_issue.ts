import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { ISSUE_OUTPUT } from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ISSUE_FIELD_PARAMS,
  FORMA_ISSUES_REGION_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaIssueResponse,
  AutodeskFormaUpdateIssueParams,
} from '@/tools/autodesk_forma/types'
import {
  buildIssueBody,
  formaPathId,
  formaProjectUrl,
  issuesHeaders,
  mapIssue,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaUpdateIssueTool: ToolConfig<
  AutodeskFormaUpdateIssueParams,
  AutodeskFormaIssueResponse
> = {
  id: 'autodesk_forma_update_issue',
  name: 'Autodesk Forma Update Issue',
  description:
    'Update an issue in an Autodesk Construction Cloud project. Only the fields you set change. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'write',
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
      description: 'ID of the issue to update',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New title (max 100 characters)',
    },
    issueSubtypeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New issue subtype ID: a subtypes[].id from List Issue Types',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New status: draft, open, pending, in_progress, in_review, completed, not_approved, in_dispute, or closed. Leave empty to keep the current status. Must be in the issue permittedStatuses',
    },
    ...FORMA_ISSUE_FIELD_PARAMS,
    unassign: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Set true to remove the current assignee. Cannot be combined with Assigned To',
    },
  },

  request: {
    url: (params) =>
      formaProjectUrl(
        '/construction/issues/v1',
        params.projectId,
        `/issues/${formaPathId(params.issueId, 'Issue ID')}`
      ),
    method: 'PATCH',
    headers: (params) => issuesHeaders(params, 'application/json'),
    body: (params) => {
      const body = buildIssueBody(params)
      if (Object.keys(body).length === 0) throw new Error('Set at least one field to update')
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
