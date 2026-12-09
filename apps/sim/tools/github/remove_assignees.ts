import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import type { GitHubIssueResource } from '@/tools/github/resources'
import { toIssueSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { IssueSummaryResponse, RemoveAssigneesParams } from '@/tools/github/types'
import { ISSUE_SUMMARY_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const removeAssigneesTool: ToolConfig<RemoveAssigneesParams, IssueSummaryResponse> = {
  id: 'github_remove_assignees',
  name: 'GitHub Remove Assignees',
  description: 'Remove assignees from an issue or pull request.',
  version: '1.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    issue_number: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue number',
    },
    assignees: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated usernames to remove',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/issues/${githubPathSegment(params.issue_number, 'issue_number')}/assignees`
      ),
    method: 'DELETE',
    headers: githubRestHeaders,
    body: (params) => ({
      assignees: params.assignees
        .split(',')
        .map((login) => login.trim())
        .filter(Boolean),
    }),
  },

  transformResponse: async (response) => {
    return { success: true, output: toIssueSummary((await response.json()) as GitHubIssueResource) }
  },

  outputs: { ...ISSUE_SUMMARY_OUTPUT_PROPERTIES },
}
