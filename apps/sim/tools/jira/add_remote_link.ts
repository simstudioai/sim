import { type JiraCall, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraAddRemoteLinkParams, JiraAddRemoteLinkResponse } from '@/tools/jira/types'
import { SUCCESS_OUTPUT, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function addRemoteLinkCall(params: JiraAddRemoteLinkParams): JiraCall {
  return {
    path: `/rest/api/3/issue/${safeUrlPathSegment(params.issueKey, 'issueKey')}/remotelink`,
    method: 'POST',
    body: {
      globalId: params.globalId || undefined,
      relationship: params.relationship || undefined,
      object: { url: params.url, title: params.title, summary: params.summary || undefined },
    },
  }
}

export const jiraAddRemoteLinkTool: ToolConfig<JiraAddRemoteLinkParams, JiraAddRemoteLinkResponse> =
  {
    id: 'jira_add_remote_link',
    name: 'Jira Add Remote Link',
    description:
      'Add a web link to a Jira issue. With a global ID that already exists on the issue, that link is updated instead',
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
      url: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'URL of the linked item',
      },
      title: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Title of the linked item',
      },
      summary: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Summary of the linked item',
      },
      relationship: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Relationship between the issue and the linked item (e.g., "causes")',
      },
      globalId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Identifier of the item on the remote system. If the issue already has a link with this ID, it is updated, and its fields left out of this call are cleared',
      },
      cloudId: {
        type: 'string',
        required: false,
        visibility: 'hidden',
        description:
          'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
      },
    },

    request: jiraRequest(addRemoteLinkCall),

    transformResponse: async (response, params, context) => {
      const data = await readJiraResponse<{ id?: number; self?: string }, JiraAddRemoteLinkParams>(
        response,
        params,
        addRemoteLinkCall,
        context
      )

      return {
        success: true,
        output: {
          ts: new Date().toISOString(),
          issueKey: params?.issueKey ?? '',
          remoteLinkId: String(data?.id ?? ''),
          self: data?.self ?? '',
          success: true,
        },
      }
    },

    outputs: {
      ts: TIMESTAMP_OUTPUT,
      success: SUCCESS_OUTPUT,
      issueKey: { type: 'string', description: 'Issue key or ID' },
      remoteLinkId: { type: 'string', description: 'ID of the created or updated remote link' },
      self: { type: 'string', description: 'REST API URL of the remote link' },
    },
  }
