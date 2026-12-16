import { githubRefPath, githubRepoPath } from '@/tools/github/request-path'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { GetGitTreeParams, GetGitTreeResponse, GitHubTreeEntry } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const getGitTreeTool: ToolConfig<GetGitTreeParams, GetGitTreeResponse> = {
  id: 'github_get_git_tree',
  name: 'GitHub Get Git Tree',
  description:
    'List the files and folders of a repository at a branch, tag, or tree SHA, optionally with every nested file in one call.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    ref: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Branch name, tag name, or tree SHA',
    },
    recursive: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include the contents of all subfolders (default false)',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/git/trees/${githubRefPath(params.ref, 'ref')}`,
        { recursive: params.recursive ? 1 : undefined }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const data = (await response.json()) as {
      sha: string
      truncated: boolean
      tree: GitHubTreeEntry[]
    }
    return {
      success: true,
      output: {
        sha: data.sha,
        truncated: data.truncated,
        items: data.tree.map((entry) => ({
          path: entry.path,
          mode: entry.mode,
          type: entry.type,
          sha: entry.sha,
          size: entry.size ?? null,
        })),
        count: data.tree.length,
      },
    }
  },

  outputs: {
    sha: { type: 'string', description: 'Tree SHA' },
    truncated: { type: 'boolean', description: 'Whether GitHub cut the list at its size limit' },
    items: {
      type: 'array',
      description: 'Tree entries',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path relative to the tree' },
          mode: { type: 'string', description: 'File mode' },
          type: { type: 'string', description: 'Entry type, such as blob (file) or tree (folder)' },
          sha: { type: 'string', description: 'Object SHA' },
          size: { type: 'number', description: 'File size in bytes', nullable: true },
        },
      },
    },
    count: { type: 'number', description: 'Number of entries returned' },
  },
}
