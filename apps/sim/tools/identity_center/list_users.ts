import type {
  IdentityCenterListUsersParams,
  IdentityCenterListUsersResponse,
} from '@/tools/identity_center/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const listUsersTool: InternalToolConfig<
  IdentityCenterListUsersParams,
  IdentityCenterListUsersResponse
> = {
  id: 'identity_center_list_users',
  name: 'Identity Center List Users',
  description: 'List the users in an Identity Store',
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
      maxResults: params.maxResults,
      nextToken: params.nextToken,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || 'Failed to list Identity Store users')
    }
    return {
      success: true,
      output: {
        users: data.users ?? [],
        nextToken: data.nextToken ?? null,
        count: data.count ?? 0,
      },
    }
  },

  outputs: {
    users: {
      type: 'array',
      description: 'Users in the Identity Store',
      items: {
        type: 'object',
        properties: {
          userId: { type: 'string', description: 'Identity Store user ID' },
          userName: { type: 'string', description: 'User name' },
          displayName: { type: 'string', description: 'Display name', nullable: true },
          email: { type: 'string', description: 'Primary email address', nullable: true },
          givenName: { type: 'string', description: 'Given (first) name', nullable: true },
          familyName: { type: 'string', description: 'Family (last) name', nullable: true },
          userStatus: {
            type: 'string',
            description: 'User status (ENABLED or DISABLED)',
            nullable: true,
          },
          title: { type: 'string', description: 'Job title', nullable: true },
          externalIds: {
            type: 'array',
            description: 'External identity provider IDs (issuer, id)',
            items: {
              type: 'object',
              properties: {
                issuer: { type: 'string', description: 'Issuer of the external ID' },
                id: { type: 'string', description: 'External ID' },
              },
            },
          },
        },
      },
    },
    nextToken: {
      type: 'string',
      description: 'Pagination token for the next page of results',
      nullable: true,
    },
    count: { type: 'number', description: 'Number of users returned' },
  },
}
