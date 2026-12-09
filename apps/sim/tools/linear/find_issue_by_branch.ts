import { ISSUE_FIELDS, type LinearIssueNode, presentIssue } from '@/tools/linear/issues'
import type {
  LinearFindIssueByBranchParams,
  LinearFindIssueByBranchResponse,
} from '@/tools/linear/types'
import { ISSUE_LIST_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearFindIssueByBranchTool: ToolConfig<
  LinearFindIssueByBranchParams,
  LinearFindIssueByBranchResponse
> = {
  id: 'linear_find_issue_by_branch',
  name: 'Linear Find Issue by Branch',
  description: 'Find the Linear issue a git branch name refers to',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    branchName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Git branch name (e.g., jane/eng-123-fix-login)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query FindIssueByBranch($branchName: String!) {
            issueVcsBranchSearch(branchName: $branchName) {
              ${ISSUE_FIELDS}
              labels(first: 50) {
                nodes { id name color }
              }
            }
          }
        `,
      variables: { branchName: params.branchName.trim() },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearIssueNode>(
      response,
      'issueVcsBranchSearch',
      'No Linear issue matches this branch name'
    )
    return { success: true, output: { issue: presentIssue(result) } }
  },

  outputs: {
    issue: {
      type: 'object',
      description: 'The issue the branch refers to',
      properties: ISSUE_LIST_OUTPUT_PROPERTIES,
    },
  },
}
