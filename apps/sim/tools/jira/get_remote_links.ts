import { jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraGetRemoteLinksParams, JiraGetRemoteLinksResponse } from '@/tools/jira/types'
import { REMOTE_LINK_ITEM_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface RawRemoteLink {
  id?: number
  self?: string
  globalId?: string
  relationship?: string
  application?: { name?: string; type?: string } | null
  object?: {
    url?: string
    title?: string
    summary?: string | null
    status?: { resolved?: boolean } | null
  } | null
}

function getRemoteLinksCall(params: JiraGetRemoteLinksParams) {
  return { path: `/rest/api/3/issue/${safeUrlPathSegment(params.issueKey, 'issueKey')}/remotelink` }
}

export const jiraGetRemoteLinksTool: ToolConfig<
  JiraGetRemoteLinksParams,
  JiraGetRemoteLinksResponse
> = {
  id: 'jira_get_remote_links',
  name: 'Jira Get Remote Links',
  description:
    'List the web links (remote issue links) on a Jira issue, such as linked pages, pull requests, or support tickets',
  version: '1.0.0',
  effect: 'read',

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
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(getRemoteLinksCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<RawRemoteLink[], JiraGetRemoteLinksParams>(
      response,
      params,
      getRemoteLinksCall,
      context
    )
    const links = data ?? []

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        issueKey: params?.issueKey ?? '',
        remoteLinks: links.map((link) => ({
          id: String(link.id ?? ''),
          globalId: link.globalId ?? null,
          relationship: link.relationship ?? null,
          url: link.object?.url ?? '',
          title: link.object?.title ?? '',
          summary: link.object?.summary ?? null,
          resolved: link.object?.status?.resolved ?? null,
          applicationName: link.application?.name ?? null,
          applicationType: link.application?.type ?? null,
          self: link.self ?? '',
        })),
        total: links.length,
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    issueKey: { type: 'string', description: 'Issue key or ID' },
    remoteLinks: {
      type: 'array',
      description: 'Remote links on the issue',
      items: { type: 'object', properties: REMOTE_LINK_ITEM_PROPERTIES },
    },
    total: { type: 'number', description: 'Number of remote links returned' },
  },
}
