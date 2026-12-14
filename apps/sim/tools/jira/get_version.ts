import { jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type {
  JiraGetVersionParams,
  JiraGetVersionResponse,
  JiraRawVersion,
} from '@/tools/jira/types'
import { PROJECT_VERSION_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import { transformVersion } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function getVersionCall(params: JiraGetVersionParams) {
  return {
    path: `/rest/api/3/version/${safeUrlPathSegment(params.versionId, 'versionId')}`,
    query: { expand: 'issuesstatus' },
  }
}

export const jiraGetVersionTool: ToolConfig<JiraGetVersionParams, JiraGetVersionResponse> = {
  id: 'jira_get_version',
  name: 'Jira Get Version',
  description:
    'Get a Jira project version (release) with its dates, release status, and issue counts by status category',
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
    versionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Version ID, from List Versions',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(getVersionCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraRawVersion, JiraGetVersionParams>(
      response,
      params,
      getVersionCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        version: transformVersion(data ?? {}),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    version: { type: 'object', description: 'The version', properties: PROJECT_VERSION_PROPERTIES },
  },
}
