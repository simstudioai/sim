import { githubRepoPath } from '@/tools/github/request-path'
import { toLabel } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { GitHubLabel, GitHubListResponse, ListLabelsParams } from '@/tools/github/types'
import { LABEL_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listLabelsTool: ToolConfig<ListLabelsParams, GitHubListResponse<GitHubLabel>> = {
  id: 'github_list_labels',
  name: 'GitHub List Labels',
  description: 'List the labels in a repository.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(`/repos/${githubRepoPath(params.owner, params.repo)}/labels`, {
        per_page: params.per_page,
        page: params.page,
      }),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const items = (await response.json()) as GitHubLabel[]
    return { success: true, output: { items: items.map(toLabel), count: items.length } }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Repository labels',
      items: { type: 'object', properties: LABEL_OUTPUT_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of items in this page' },
  },
}
