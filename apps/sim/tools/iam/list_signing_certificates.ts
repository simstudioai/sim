import type {
  IAMListSigningCertificatesParams,
  IAMListSigningCertificatesResponse,
} from '@/tools/iam/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const listSigningCertificatesTool: InternalToolConfig<
  IAMListSigningCertificatesParams,
  IAMListSigningCertificatesResponse
> = {
  id: 'iam_list_signing_certificates',
  name: 'IAM List Signing Certificates',
  description: 'List the X.509 signing certificates of an IAM user',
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
      throw new Error(data.error || 'Failed to list signing certificates')
    }

    return {
      success: true,
      output: {
        certificates: data.certificates ?? [],
        isTruncated: data.isTruncated ?? false,
        marker: data.marker ?? null,
        count: data.count ?? 0,
      },
    }
  },

  outputs: {
    certificates: {
      type: 'array',
      description: 'Signing certificates of the user',
      items: {
        type: 'object',
        properties: {
          userName: { type: 'string', description: 'User the certificate belongs to' },
          certificateId: { type: 'string', description: 'Certificate ID' },
          status: {
            type: 'string',
            description: 'Certificate status (Active, Inactive, or Expired)',
          },
          uploadDate: {
            type: 'string',
            description: 'Date the certificate was uploaded',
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
