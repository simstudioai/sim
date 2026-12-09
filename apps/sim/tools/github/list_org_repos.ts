import { githubPathSegment } from '@/tools/github/request-path'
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
  ListOrgReposParams,
} from '@/tools/github/types'
import { REPOSITORY_SUMMARY_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listOrgReposTool: ToolConfig<
  ListOrgReposParams,
  GitHubListResponse<GitHubRepositorySummary>
> = {
  id: 'github_list_org_repos',
  name: 'GitHub List Organization Repositories',
  description: 'List the repositories of an organization.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    org: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Organization name',
    },
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Repository type: all (default), public, private, forks, sources, or member',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort by created, updated, pushed, or full_name (default: created)',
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
      githubRestUrl(`/orgs/${githubPathSegment(params.org, 'org')}/repos`, {
        type: params.type,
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
