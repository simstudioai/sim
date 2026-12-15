import type { IAMDeleteUserPermissionsBoundaryParams, IAMMessageResponse } from '@/tools/iam/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const deleteUserPermissionsBoundaryTool: InternalToolConfig<
  IAMDeleteUserPermissionsBoundaryParams,
  IAMMessageResponse
> = {
  id: 'iam_delete_user_permissions_boundary',
  name: 'IAM Delete User Permissions Boundary',
  description:
    'Remove the permissions boundary from an IAM user. This can widen what the user may do, since only their permissions policies then limit them',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: AWS_CREDENTIAL_OAUTH,

  params: {
    region: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'AWS region (e.g., us-east-1)',
    },
    accessKeyId: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'AWS access key ID',
    },
    secretAccessKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'AWS secret access key',
    },
    userName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the IAM user to remove the permissions boundary from',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      userName: params.userName,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Failed to delete user permissions boundary')
    }

    return {
      success: true,
      output: {
        message: data.message ?? '',
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Operation status message' },
  },
}
