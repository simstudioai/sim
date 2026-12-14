import { type JiraCall, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraDeleteRemoteLinkParams, JiraDeleteRemoteLinkResponse } from '@/tools/jira/types'
import { SUCCESS_OUTPUT, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function deleteRemoteLinkCall(params: JiraDeleteRemoteLinkParams): JiraCall {
  return {
    path: `/rest/api/3/issue/${safeUrlPathSegment(params.issueKey, 'issueKey')}/remotelink/${safeUrlPathSegment(params.remoteLinkId, 'remoteLinkId')}`,
    method: 'DELETE',
  }
}

export const jiraDeleteRemoteLinkTool: ToolConfig<
  JiraDeleteRemoteLinkParams,
  JiraDeleteRemoteLinkResponse
> = {
  id: 'jira_delete_remote_link',
  name: 'Jira Delete Remote Link',
  description: 'Delete a web link (remote issue link) from a Jira issue',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'jira',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Jira',
    },
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Your Jira domain (e.g., yourcompany.atlassian.net)',
    },
    issueKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jira issue key or ID (e.g., PROJ-123)',
    },
    remoteLinkId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the remote link, from Get Remote Links',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(deleteRemoteLinkCall),

  transformResponse: async (response, params, context) => {
    await readJiraResponse(response, params, deleteRemoteLinkCall, context)

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        issueKey: params?.issueKey ?? '',
        remoteLinkId: String(params?.remoteLinkId ?? ''),
        success: true,
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    success: SUCCESS_OUTPUT,
    issueKey: { type: 'string', description: 'Issue key or ID' },
    remoteLinkId: { type: 'string', description: 'Deleted remote link ID' },
  },
}
