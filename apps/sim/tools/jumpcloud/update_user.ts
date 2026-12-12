import type { JumpCloudUpdateUserParams, JumpCloudUserResponse } from '@/tools/jumpcloud/types'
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
import { safeUrlPathSegment } from '@/tools/url-path'

const UPDATE_STATES = new Set(['ACTIVATED', 'SUSPENDED'])

export const jumpcloudUpdateUserTool: ToolConfig<JumpCloudUpdateUserParams, JumpCloudUserResponse> =
  {
    id: 'jumpcloud_update_user',
    name: 'JumpCloud Update User',
    description:
      'Update a JumpCloud user. Only the fields you set are sent; everything else is left as it is. Setting the state to ACTIVATED restores a suspended user.',
    version: '1.0.0',
    effect: 'write',
    oauth: JUMPCLOUD_OAUTH,
    params: {
      ...JUMPCLOUD_AUTH_PARAMS,
      userId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'JumpCloud user ID, as returned by Search Users',
      },
      username: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New username',
      },
      email: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New primary email address',
      },
      ...JUMPCLOUD_PROFILE_PARAMS,
      state: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'ACTIVATED or SUSPENDED. Omit to leave the state unchanged',
      },
    },
    request: {
      url: (params) =>
        jumpcloudV1Url(params, `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}`),
      method: 'PUT',
      headers: jumpcloudHeaders,
      body: (params) => {
        const body: Record<string, unknown> = jumpcloudProfileBody(params)
        const username = params.username?.trim()
        if (username) body.username = username
        const state = params.state?.trim().toUpperCase()
        if (state) {
          if (!UPDATE_STATES.has(state)) throw new Error('State must be ACTIVATED or SUSPENDED')
          body.state = state
        }
        if (Object.keys(body).length === 0) throw new Error('Set at least one field to update')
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
        description: 'The updated user',
        properties: JUMPCLOUD_USER_PROPERTIES,
      },
    },
  }
