import type {
  IdentityCenterListGroupMembershipsForMemberParams,
  IdentityCenterListGroupMembershipsResponse,
} from '@/tools/identity_center/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const listGroupMembershipsForMemberTool: InternalToolConfig<
  IdentityCenterListGroupMembershipsForMemberParams,
  IdentityCenterListGroupMembershipsResponse
> = {
  id: 'identity_center_list_group_memberships_for_member',
  name: 'Identity Center List Group Memberships for User',
  description:
    'List the Identity Store groups a user belongs to, with the membership ID needed to remove each one',
  version: '1.0.0',
  effect: 'read',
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
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Identity Store user ID whose groups to list',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of results to return (1-100)',
    },
    nextToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination token from a previous request',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      identityStoreId: params.identityStoreId,
      userId: params.userId,
      maxResults: params.maxResults,
      nextToken: params.nextToken,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || 'Failed to list group memberships for user')
    }
    return {
      success: true,
      output: {
        memberships: data.memberships ?? [],
        nextToken: data.nextToken ?? null,
        count: data.count ?? 0,
      },
    }
  },

  outputs: {
    memberships: {
      type: 'array',
      description: 'Group memberships of the user',
      items: {
        type: 'object',
        properties: {
          membershipId: { type: 'string', description: 'Identity Store membership ID' },
          groupId: { type: 'string', description: 'Identity Store group ID' },
          userId: { type: 'string', description: 'Identity Store user ID', nullable: true },
        },
      },
    },
    nextToken: {
      type: 'string',
      description: 'Pagination token for the next page of results',
      nullable: true,
    },
    count: { type: 'number', description: 'Number of memberships returned' },
  },
}
