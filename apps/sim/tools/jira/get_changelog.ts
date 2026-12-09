import { jiraPageOutput, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraGetChangelogParams, JiraGetChangelogResponse, JiraPage } from '@/tools/jira/types'
import {
  CHANGELOG_ITEM_PROPERTIES,
  PAGE_OUTPUT_PROPERTIES,
  TIMESTAMP_OUTPUT,
} from '@/tools/jira/types'
import { transformUser } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface RawChangelogItem {
  field?: string
  fieldId?: string
  fieldtype?: string
  from?: string | null
  fromString?: string | null
  to?: string | null
  toString?: unknown
}

interface RawChangelog {
  id?: string
  author?: unknown
  created?: string
  items?: RawChangelogItem[]
}

function getChangelogCall(params: JiraGetChangelogParams) {
  return {
    path: `/rest/api/3/issue/${safeUrlPathSegment(params.issueKey, 'issueKey')}/changelog`,
    query: { startAt: params.startAt, maxResults: params.maxResults },
  }
}

export const jiraGetChangelogTool: ToolConfig<JiraGetChangelogParams, JiraGetChangelogResponse> = {
  id: 'jira_get_changelog',
  name: 'Jira Get Changelog',
  description:
    'Get the change history of a Jira issue, oldest first: who changed which field, when, and the old and new values',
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
    startAt: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Index of the first item to return (default: 0)',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of items to return per page (default: 100)',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(getChangelogCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraPage<RawChangelog>, JiraGetChangelogParams>(
      response,
      params,
      getChangelogCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        issueKey: params?.issueKey ?? '',
        changes: (data?.values ?? []).map((change) => ({
          id: change.id ?? '',
          author: transformUser(change.author),
          created: change.created ?? '',
          items: (change.items ?? []).map((item) => ({
            field: item.field ?? '',
            fieldId: item.fieldId ?? null,
            fieldType: item.fieldtype ?? null,
            from: item.from ?? null,
            fromText: item.fromString ?? null,
            to: item.to ?? null,
            // An item without its own `toString` inherits Object.prototype.toString.
            toText: typeof item.toString === 'string' ? item.toString : null,
          })),
        })),
        ...jiraPageOutput(data),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    issueKey: { type: 'string', description: 'Issue key or ID' },
    changes: {
      type: 'array',
      description: 'Changes to the issue, oldest first',
      items: { type: 'object', properties: CHANGELOG_ITEM_PROPERTIES },
    },
    ...PAGE_OUTPUT_PROPERTIES,
  },
}
