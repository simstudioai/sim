import type {
  IdentityCenterDeleteGroupMembershipParams,
  IdentityCenterMessageResponse,
} from '@/tools/identity_center/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const deleteGroupMembershipTool: InternalToolConfig<
  IdentityCenterDeleteGroupMembershipParams,
  IdentityCenterMessageResponse
> = {
  id: 'identity_center_delete_group_membership',
  name: 'Identity Center Remove User from Group',
  description:
    'Remove a user from an Identity Store group by membership ID (from List Group Memberships for User). If users come from an external identity provider (SCIM) or Active Directory, the change is not synced back there, and a later SCIM sync may not correct it',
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
    identityStoreId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Identity Store ID (e.g., d-1234567890)',
    },
    membershipId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Identity Store group membership ID to delete',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      identityStoreId: params.identityStoreId,
      membershipId: params.membershipId,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || 'Failed to delete group membership')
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
