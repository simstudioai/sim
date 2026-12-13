import { jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraListLinkTypesParams, JiraListLinkTypesResponse } from '@/tools/jira/types'
import { LINK_TYPE_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'

interface RawLinkTypes {
  issueLinkTypes?: Array<{
    id?: string
    name?: string
    inward?: string
    outward?: string
    self?: string
  }>
}

function listLinkTypesCall() {
  return { path: '/rest/api/3/issueLinkType' }
}

export const jiraListLinkTypesTool: ToolConfig<JiraListLinkTypesParams, JiraListLinkTypesResponse> =
  {
    id: 'jira_list_link_types',
    name: 'Jira List Link Types',
    description:
      'List the issue link types on the Jira site (e.g., Blocks, Duplicate) with their inward and outward descriptions',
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
      cloudId: {
        type: 'string',
        required: false,
        visibility: 'hidden',
        description:
          'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
      },
    },

    request: jiraRequest(listLinkTypesCall),

    transformResponse: async (response, params, context) => {
      const data = await readJiraResponse<RawLinkTypes, JiraListLinkTypesParams>(
        response,
        params,
        listLinkTypesCall,
        context
      )
      const linkTypes = data?.issueLinkTypes ?? []

      return {
        success: true,
        output: {
          ts: new Date().toISOString(),
          linkTypes: linkTypes.map((type) => ({
            id: type.id ?? '',
            name: type.name ?? '',
            inward: type.inward ?? '',
            outward: type.outward ?? '',
            self: type.self ?? '',
          })),
          total: linkTypes.length,
        },
      }
    },

    outputs: {
      ts: TIMESTAMP_OUTPUT,
      linkTypes: {
        type: 'array',
        description: 'Issue link types. Use a name with Create Issue Link',
        items: { type: 'object', properties: LINK_TYPE_PROPERTIES },
      },
      total: { type: 'number', description: 'Number of link types returned' },
    },
  }
