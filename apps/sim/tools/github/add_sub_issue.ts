import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import type { GitHubIssueResource } from '@/tools/github/resources'
import { toIssueSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { AddSubIssueParams, IssueSummaryResponse } from '@/tools/github/types'
import { ISSUE_SUMMARY_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const addSubIssueTool: ToolConfig<AddSubIssueParams, IssueSummaryResponse> = {
  id: 'github_add_sub_issue',
  name: 'GitHub Add Sub-Issue',
  description: 'Add an existing issue as a sub-issue of another issue.',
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
      description:
        'ID of the issue to add (the id field, not the issue number); it must belong to the same repository owner as the parent',
    },
    replace_parent: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Replace the current parent of the sub-issue',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/issues/${githubPathSegment(params.issue_number, 'issue_number')}/sub_issues`
      ),
    method: 'POST',
    headers: githubRestHeaders,
    body: (params) => ({
      sub_issue_id: Number(params.sub_issue_id),
      ...(params.replace_parent === undefined ? {} : { replace_parent: params.replace_parent }),
    }),
  },

  transformResponse: async (response) => {
    return { success: true, output: toIssueSummary((await response.json()) as GitHubIssueResource) }
  },

  outputs: { ...ISSUE_SUMMARY_OUTPUT_PROPERTIES },
}
