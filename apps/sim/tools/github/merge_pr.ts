import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import type { MergePRParams, MergePRV2Params, MergeResultResponse } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

function mergePRBody(params: MergePRParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (params.commit_title !== undefined) body.commit_title = params.commit_title
  if (params.commit_message !== undefined) body.commit_message = params.commit_message
  if (params.merge_method !== undefined) body.merge_method = params.merge_method
  return body
}

export const mergePRTool: ToolConfig<MergePRParams, MergeResultResponse> = {
  id: 'github_merge_pr',
  name: 'GitHub Merge Pull Request',
  description: 'Merge a pull request in a GitHub repository',
  version: '1.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    owner: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Repository owner',
    },
    repo: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Repository name',
    },
    pullNumber: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Pull request number',
    },
    commit_title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title for the merge commit',
    },
    commit_message: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Extra detail to append to merge commit message',
    },
    merge_method: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Merge method: merge, squash, or rebase',
      default: 'merge',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'GitHub API token',
    },
  },

  request: {
    url: (params) =>
      `https://api.github.com/repos/${githubRepoPath(params.owner, params.repo)}/pulls/${githubPathSegment(params.pullNumber, 'pullNumber')}/merge`,
    method: 'PUT',
    headers: (params) => ({
      Accept: 'application/vnd.github.v3+json',
      Authorization: `Bearer ${params.apiKey}`,
      'X-GitHub-Api-Version': '2022-11-28',
    }),
    body: mergePRBody,
  },

  transformResponse: async (response) => {
    if (response.status === 405 || response.status === 409) {
      const error = await response.json()
      const message =
        error.message ||
        (response.status === 409
          ? 'Head branch was modified; review and try the merge again'
          : 'Pull request is not mergeable')
      return {
        success: false,
        error: message,
        output: {
          content: '',
          metadata: {
            sha: '',
            merged: false,
            message,
          },
        },
      }
    }

    const result = await response.json()

    const content = `PR merged successfully!
SHA: ${result.sha}
Message: ${result.message}`

    return {
      success: true,
      output: {
        content,
        metadata: {
          sha: result.sha,
          merged: result.merged,
          message: result.message,
        },
      },
    }
  },

  outputs: {
    content: { type: 'string', description: 'Human-readable merge confirmation' },
    metadata: {
      type: 'object',
      description: 'Merge result metadata',
      properties: {
        sha: { type: 'string', description: 'Merge commit SHA' },
        merged: { type: 'boolean', description: 'Whether merge was successful' },
        message: { type: 'string', description: 'Response message' },
      },
    },
  },
}

export const mergePRV2Tool: ToolConfig<MergePRV2Params, any> = {
  id: 'github_merge_pr_v2',
  name: mergePRTool.name,
  description: mergePRTool.description,
  version: '2.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,
  params: {
    ...mergePRTool.params,
    expected_head_sha: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'SHA the head of the pull request must match; the merge is refused if it does not',
    },
  },
  request: {
    ...mergePRTool.request,
    body: (params) => ({
      ...mergePRBody(params),
      ...(params.expected_head_sha ? { sha: params.expected_head_sha } : {}),
    }),
  },

  transformResponse: async (response: Response) => {
    if (response.status === 405 || response.status === 409) {
      const error = await response.json()
      const message =
        error.message ||
        (response.status === 409
          ? 'Head branch was modified; review and try the merge again'
          : 'Pull request is not mergeable')
      return {
        success: false,
        error: message,
        output: {
          sha: null,
          merged: false,
          message,
        },
      }
    }

    const result = await response.json()
    return {
      success: true,
      output: {
        sha: result.sha,
        merged: result.merged,
        message: result.message,
      },
    }
  },

  outputs: {
    sha: { type: 'string', description: 'Merge commit SHA', optional: true },
    merged: { type: 'boolean', description: 'Whether merge was successful' },
    message: { type: 'string', description: 'Response message' },
  },
}
