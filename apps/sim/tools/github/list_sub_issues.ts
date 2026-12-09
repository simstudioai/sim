import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import type { GitHubIssueResource } from '@/tools/github/resources'
import { toIssueSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GitHubIssueSummary,
  GitHubListResponse,
  ListSubIssuesParams,
} from '@/tools/github/types'
import { ISSUE_SUMMARY_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listSubIssuesTool: ToolConfig<
  ListSubIssuesParams,
  GitHubListResponse<GitHubIssueSummary>
> = {
  id: 'github_list_sub_issues',
  name: 'GitHub List Sub-Issues',
  description: 'List the sub-issues of an issue.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    issue_number: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue number',
    },
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/issues/${githubPathSegment(params.issue_number, 'issue_number')}/sub_issues`,
        { per_page: params.per_page, page: params.page }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const items = (await response.json()) as GitHubIssueResource[]
    return { success: true, output: { items: items.map(toIssueSummary), count: items.length } }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Sub-issues',
      items: { type: 'object', properties: ISSUE_SUMMARY_OUTPUT_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of items in this page' },
  },
}
