import type {
  IdentityCenterCreateGroupMembershipParams,
  IdentityCenterCreateGroupMembershipResponse,
} from '@/tools/identity_center/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const createGroupMembershipTool: InternalToolConfig<
  IdentityCenterCreateGroupMembershipParams,
  IdentityCenterCreateGroupMembershipResponse
> = {
  id: 'identity_center_create_group_membership',
  name: 'Identity Center Add User to Group',
  description:
    'Add a user to an Identity Store group, granting the access assigned to that group. If users come from an external identity provider (SCIM) or Active Directory, the change is not synced back there, and a later SCIM sync may not correct it',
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
    groupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Identity Store group ID',
    },
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Identity Store user ID to add',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      identityStoreId: params.identityStoreId,
      groupId: params.groupId,
      userId: params.userId,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || 'Failed to create group membership')
    }
    return {
      success: true,
      output: {
        message: data.message ?? '',
        membershipId: data.membershipId ?? '',
        identityStoreId: data.identityStoreId ?? '',
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Operation status message' },
    membershipId: {
      type: 'string',
      description: 'ID of the new membership, used to remove it later',
    },
    identityStoreId: { type: 'string', description: 'Identity Store the membership belongs to' },
  },
}
