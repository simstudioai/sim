import type { IAMListSshPublicKeysParams, IAMListSshPublicKeysResponse } from '@/tools/iam/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const listSshPublicKeysTool: InternalToolConfig<
  IAMListSshPublicKeysParams,
  IAMListSshPublicKeysResponse
> = {
  id: 'iam_list_ssh_public_keys',
  name: 'IAM List SSH Public Keys',
  description: 'List the SSH public keys of an IAM user (used for AWS CodeCommit)',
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
        'The name of the IAM user. Leave blank only to list the credential’s own IAM user; always set it when acting on someone else',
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
      maxItems: params.maxItems,
      marker: params.marker,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Failed to list SSH public keys')
    }

    return {
      success: true,
      output: {
        sshPublicKeys: data.sshPublicKeys ?? [],
        isTruncated: data.isTruncated ?? false,
        marker: data.marker ?? null,
        count: data.count ?? 0,
      },
    }
  },

  outputs: {
    sshPublicKeys: {
      type: 'array',
      description: 'SSH public keys of the user',
      items: {
        type: 'object',
        properties: {
          userName: { type: 'string', description: 'User the key belongs to' },
          sshPublicKeyId: { type: 'string', description: 'SSH public key ID' },
          status: { type: 'string', description: 'Key status (Active, Inactive, or Expired)' },
          uploadDate: { type: 'string', description: 'Date the key was uploaded', nullable: true },
        },
      },
    },
    isTruncated: { type: 'boolean', description: 'Whether there are more results' },
    marker: { type: 'string', description: 'Pagination marker for the next page', nullable: true },
    count: { type: 'number', description: 'Number of items returned' },
  },
}
