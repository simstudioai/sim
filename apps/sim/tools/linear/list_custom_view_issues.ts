import { ISSUE_FIELDS, type LinearIssueNode, presentIssue } from '@/tools/linear/issues'
import type {
  LinearConnection,
  LinearListCustomViewIssuesParams,
  LinearListCustomViewIssuesResponse,
} from '@/tools/linear/types'
import { ISSUE_LIST_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import {
  linearHeaders,
  linearNestedPageSize,
  linearPage,
  readLinearField,
} from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListCustomViewIssuesTool: ToolConfig<
  LinearListCustomViewIssuesParams,
  LinearListCustomViewIssuesResponse
> = {
  id: 'linear_list_custom_view_issues',
  name: 'Linear List Custom View Issues',
  description: 'List the issues that match a Linear custom view',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    customViewId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Custom view ID or slug',
    },
    first: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Number of results to return (default: 50, max: 250). Above 120, each issue lists fewer than 50 labels (18 at 250)',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor for the next page',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => {
      const page = linearPage(params)
      return {
        query: `
          query ListCustomViewIssues($id: String!, $first: Int, $after: String, $labelsFirst: Int) {
            customView(id: $id) {
              issues(first: $first, after: $after) {
                nodes {
                  ${ISSUE_FIELDS}
                  labels(first: $labelsFirst) {
                    nodes { id name color }
                  }
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        `,
        variables: {
          id: params.customViewId.trim(),
          ...page,
          labelsFirst: linearNestedPageSize(page.first),
        },
      }
    },
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ issues: LinearConnection<LinearIssueNode> }>(
      response,
      'customView',
      'Custom view not found'
    )
    return {
      success: true,
      output: { issues: result.issues.nodes.map(presentIssue), pageInfo: result.issues.pageInfo },
    }
  },

  outputs: {
    issues: {
      type: 'array',
      description: 'Issues in the view',
      items: { type: 'object', properties: ISSUE_LIST_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
