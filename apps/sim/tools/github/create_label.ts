import { githubRepoPath } from '@/tools/github/request-path'
import { toLabel } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { CreateLabelParams, CreateLabelResponse, GitHubLabel } from '@/tools/github/types'
import { LABEL_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const createLabelTool: ToolConfig<CreateLabelParams, CreateLabelResponse> = {
  id: 'github_create_label',
  name: 'GitHub Create Label',
  description: 'Create a label in a repository.',
  version: '1.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    name: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Label name' },
    color: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Hexadecimal color code without the leading #',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Short description, 100 characters or fewer',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) => githubRestUrl(`/repos/${githubRepoPath(params.owner, params.repo)}/labels`),
    method: 'POST',
    headers: githubRestHeaders,
    body: (params) => {
      const color = String(params.color ?? '')
        .trim()
        .replace(/^#/, '')
      return {
        name: params.name,
        ...(color ? { color } : {}),
        ...(params.description ? { description: params.description } : {}),
      }
    },
  },

  transformResponse: async (response) => {
    return { success: true, output: toLabel((await response.json()) as GitHubLabel) }
  },

  outputs: { ...LABEL_OUTPUT_PROPERTIES },
}
