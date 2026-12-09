import { githubPathSegment } from '@/tools/github/request-path'
import { toUserProfile } from '@/tools/github/resources'
import { githubApiKeyParam, githubRestHeaders, githubRestUrl } from '@/tools/github/rest'
import type { GetUserParams, GitHubUserProfile, UserProfileResponse } from '@/tools/github/types'
import { USER_PROFILE_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const getUserTool: ToolConfig<GetUserParams, UserProfileResponse> = {
  id: 'github_get_user',
  name: 'GitHub Get User',
  description: 'Get the public profile of a GitHub user.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    username: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'GitHub username',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) => githubRestUrl(`/users/${githubPathSegment(params.username, 'username')}`),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    return { success: true, output: toUserProfile((await response.json()) as GitHubUserProfile) }
  },

  outputs: { ...USER_PROFILE_OUTPUT_PROPERTIES },
}
