import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import type { GitHubIssueResource } from '@/tools/github/resources'
import { toIssueSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { IssueSummaryResponse, RemoveSubIssueParams } from '@/tools/github/types'
import { ISSUE_SUMMARY_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const removeSubIssueTool: ToolConfig<RemoveSubIssueParams, IssueSummaryResponse> = {
  id: 'github_remove_sub_issue',
  name: 'GitHub Remove Sub-Issue',
  description: 'Remove a sub-issue from its parent issue. The sub-issue itself is not deleted.',
  version: '1.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    issue_number: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Parent issue number',
    },
    sub_issue_id: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the sub-issue to remove (the id field, not the issue number)',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/issues/${githubPathSegment(params.issue_number, 'issue_number')}/sub_issue`
      ),
    method: 'DELETE',
    headers: githubRestHeaders,
    body: (params) => ({ sub_issue_id: Number(params.sub_issue_id) }),
  },

  transformResponse: async (response) => {
    return { success: true, output: toIssueSummary((await response.json()) as GitHubIssueResource) }
  },

  outputs: { ...ISSUE_SUMMARY_OUTPUT_PROPERTIES },
}
