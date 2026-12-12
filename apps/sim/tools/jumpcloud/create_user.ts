import type { JumpCloudCreateUserParams, JumpCloudUserResponse } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PROFILE_PARAMS,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_PROPERTIES,
  jumpcloudHeaders,
  jumpcloudProfileBody,
  jumpcloudV1Url,
  mapJumpCloudUser,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

const CREATE_STATES = new Set(['STAGED', 'ACTIVATED'])

export const jumpcloudCreateUserTool: ToolConfig<JumpCloudCreateUserParams, JumpCloudUserResponse> =
  {
    id: 'jumpcloud_create_user',
    name: 'JumpCloud Create User',
    description:
      "Create a JumpCloud user. Without a state, JumpCloud applies the organization's default for new users. No password is set: the user sets one from the activation email.",
    version: '1.0.0',
    effect: 'write',
    oauth: JUMPCLOUD_OAUTH,
    params: {
      ...JUMPCLOUD_AUTH_PARAMS,
      username: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Username, unique in the organization',
      },
      email: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Primary email address, unique in the organization',
      },
      ...JUMPCLOUD_PROFILE_PARAMS,
      state: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          "STAGED (created but not yet active) or ACTIVATED. Omit to use the organization's default",
      },
    },
    request: {
      url: (params) => jumpcloudV1Url(params, '/systemusers'),
      method: 'POST',
      headers: jumpcloudHeaders,
      body: (params) => {
        const username = params.username?.trim()
        const email = params.email?.trim()
        if (!username || !email) throw new Error('Username and email are required')
        const body: Record<string, unknown> = { ...jumpcloudProfileBody(params), username, email }
        const state = params.state?.trim().toUpperCase()
        if (state) {
          if (!CREATE_STATES.has(state)) throw new Error('State must be STAGED or ACTIVATED')
          body.state = state
        }
        return body
      },
      redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    },
    transformResponse: async (response) => ({
      success: true,
      output: { user: mapJumpCloudUser(await response.json()) },
    }),
    outputs: {
      user: {
        type: 'json',
        description: 'The created user',
        properties: JUMPCLOUD_USER_PROPERTIES,
      },
    },
  }
