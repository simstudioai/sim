import type {
  IdentityCenterCreateUserParams,
  IdentityCenterCreateUserResponse,
} from '@/tools/identity_center/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const createUserTool: InternalToolConfig<
  IdentityCenterCreateUserParams,
  IdentityCenterCreateUserResponse
> = {
  id: 'identity_center_create_user',
  name: 'Identity Center Create User',
  description:
    'Create a user in an Identity Store. If users come from an external identity provider (SCIM) or Active Directory, the change is not synced back there, and a later SCIM sync may not correct it',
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
    userName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Unique user name, used to sign in (no spaces)',
    },
    displayName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Display name (e.g., Jane Doe)',
    },
    givenName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Given (first) name',
    },
    familyName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Family (last) name',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Primary email address',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Job title',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      identityStoreId: params.identityStoreId,
      userName: params.userName,
      displayName: params.displayName,
      givenName: params.givenName,
      familyName: params.familyName,
      email: params.email || undefined,
      title: params.title || undefined,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || 'Failed to create Identity Store user')
    }
    return {
      success: true,
      output: {
        message: data.message ?? '',
        userId: data.userId ?? '',
        identityStoreId: data.identityStoreId ?? '',
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Operation status message' },
    userId: { type: 'string', description: 'Identity Store ID of the new user' },
    identityStoreId: { type: 'string', description: 'Identity Store the user was created in' },
  },
}
