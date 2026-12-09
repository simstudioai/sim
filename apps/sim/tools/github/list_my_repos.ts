import { toRepositorySummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GitHubListResponse,
  GitHubRepositorySummary,
  ListMyReposParams,
} from '@/tools/github/types'
import { REPOSITORY_SUMMARY_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listMyReposTool: ToolConfig<
  ListMyReposParams,
  GitHubListResponse<GitHubRepositorySummary>
> = {
  id: 'github_list_my_repos',
  name: 'GitHub List My Repositories',
  description: 'List the repositories the connected account can access.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    visibility: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Repository visibility: all (default), public, or private',
    },
    affiliation: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated list of owner, collaborator, and organization_member (default: all three)',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort by created, updated, pushed, or full_name (default: full_name)',
    },
    direction: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort direction: asc or desc (default: asc for full_name, otherwise desc)',
    },
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl('/user/repos', {
        visibility: params.visibility,
        affiliation: params.affiliation,
        sort: params.sort,
        direction: params.direction,
        per_page: params.per_page,
        page: params.page,
      }),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const items = (await response.json()) as GitHubRepositorySummary[]
    return { success: true, output: { items: items.map(toRepositorySummary), count: items.length } }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Repositories',
      items: { type: 'object', properties: REPOSITORY_SUMMARY_OUTPUT_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of items in this page' },
  },
}
