import { toUserProfile } from '@/tools/github/resources'
import { githubApiKeyParam, githubRestHeaders, githubRestUrl } from '@/tools/github/rest'
import type {
  GetAuthenticatedUserParams,
  GitHubUserProfile,
  UserProfileResponse,
} from '@/tools/github/types'
import { USER_PROFILE_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const getAuthenticatedUserTool: ToolConfig<GetAuthenticatedUserParams, UserProfileResponse> =
  {
    id: 'github_get_authenticated_user',
    name: 'GitHub Get Authenticated User',
    description: 'Get the profile of the connected account.',
    version: '1.0.0',
    effect: 'read',
    oauth: GITHUB_CREDENTIAL_OAUTH,

    params: {
      apiKey: githubApiKeyParam,
    },

    request: {
      url: () => githubRestUrl('/user'),
      method: 'GET',
      headers: githubRestHeaders,
    },

    transformResponse: async (response) => {
      return { success: true, output: toUserProfile((await response.json()) as GitHubUserProfile) }
    },

    outputs: { ...USER_PROFILE_OUTPUT_PROPERTIES },
  }
