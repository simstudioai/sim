import type { ToolConfig } from '@/tools/types'

export const githubApiKeyParam = {
  type: 'string',
  required: true,
  visibility: 'user-only',
  description: 'GitHub Personal Access Token',
} as const satisfies ToolConfig['params'][string]

export const githubRepositoryParams = {
  owner: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Repository owner (user or organization)',
  },
  repo: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Repository name',
  },
} as const satisfies ToolConfig['params']

export const githubPagingParams = {
  per_page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page (default 30, max 100)',
  },
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Page number of the results to fetch (default 1)',
  },
} as const satisfies ToolConfig['params']

export function githubRestHeaders(params: { apiKey: string }): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${params.apiKey}`,
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

/** Builds an `api.github.com` URL, leaving out query values that are unset or blank. */
export function githubRestUrl(
  path: string,
  query: Record<string, string | number | boolean | null | undefined> = {}
): string {
  const url = new URL(`https://api.github.com${path}`)
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null || String(value).trim() === '') continue
    url.searchParams.set(name, String(value))
  }
  return url.toString()
}
