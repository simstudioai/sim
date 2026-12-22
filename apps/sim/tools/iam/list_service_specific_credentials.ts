import type {
  IAMListServiceSpecificCredentialsParams,
  IAMListServiceSpecificCredentialsResponse,
} from '@/tools/iam/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const listServiceSpecificCredentialsTool: InternalToolConfig<
  IAMListServiceSpecificCredentialsParams,
  IAMListServiceSpecificCredentialsResponse
> = {
  id: 'iam_list_service_specific_credentials',
  name: 'IAM List Service-Specific Credentials',
  description:
    'List the service-specific credentials of an IAM user or of every user, such as CodeCommit Git credentials. Passwords are never returned',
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
    userName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The name of the IAM user. Leave blank only to list the credential’s own IAM user; always set it when acting on someone else. Leave blank when All Users is set',
    },
    allUsers: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'List the credentials of every IAM user in the account instead of one user',
    },
    serviceName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only list credentials for this AWS service (e.g., codecommit.amazonaws.com)',
    },
    maxItems: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of items to return (1-1000)',
    },
    marker: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination marker from a previous request',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      userName: params.userName,
      allUsers: params.allUsers || undefined,
      serviceName: params.serviceName,
      maxItems: params.maxItems,
      marker: params.marker,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Failed to list service-specific credentials')
    }

    return {
      success: true,
      output: {
        serviceSpecificCredentials: data.serviceSpecificCredentials ?? [],
        isTruncated: data.isTruncated ?? false,
        marker: data.marker ?? null,
        count: data.count ?? 0,
      },
    }
  },

  outputs: {
    serviceSpecificCredentials: {
      type: 'array',
      description: 'Service-specific credentials of the user',
      items: {
        type: 'object',
        properties: {
          userName: { type: 'string', description: 'User the credential belongs to' },
          serviceName: { type: 'string', description: 'Service the credential is for' },
          serviceUserName: {
            type: 'string',
            description: 'Generated user name for the credential',
            nullable: true,
          },
          serviceCredentialAlias: {
            type: 'string',
            description:
              'Public part of a Bedrock or CloudWatch Logs API key (user name plus a version suffix)',
            nullable: true,
          },
          serviceSpecificCredentialId: { type: 'string', description: 'Credential ID' },
          status: {
            type: 'string',
            description: 'Credential status (Active, Inactive, or Expired)',
          },
          createDate: {
            type: 'string',
            description: 'Date the credential was created',
            nullable: true,
          },
          expirationDate: {
            type: 'string',
            description: 'Date the credential expires, when it has one',
            nullable: true,
          },
        },
      },
    },
    isTruncated: { type: 'boolean', description: 'Whether there are more results' },
    marker: { type: 'string', description: 'Pagination marker for the next page', nullable: true },
    count: { type: 'number', description: 'Number of items returned' },
  },
}
