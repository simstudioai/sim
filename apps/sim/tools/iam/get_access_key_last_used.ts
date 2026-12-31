import type {
  IAMGetAccessKeyLastUsedParams,
  IAMGetAccessKeyLastUsedResponse,
} from '@/tools/iam/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const getAccessKeyLastUsedTool: InternalToolConfig<
  IAMGetAccessKeyLastUsedParams,
  IAMGetAccessKeyLastUsedResponse
> = {
  id: 'iam_get_access_key_last_used',
  name: 'IAM Get Access Key Last Used',
  description:
    'Get when an access key was last used, and with which service and region. A key never used since IAM began tracking has no date and N/A for service and region',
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
    accessKeyIdToCheck: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The access key ID to check (e.g., AKIA...)',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      accessKeyIdToCheck: params.accessKeyIdToCheck,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Failed to get access key last used')
    }

    return {
      success: true,
      output: {
        userName: data.userName ?? '',
        lastUsedDate: data.lastUsedDate ?? null,
        serviceName: data.serviceName ?? '',
        region: data.region ?? '',
      },
    }
  },

  outputs: {
    userName: { type: 'string', description: 'IAM user that owns the access key' },
    lastUsedDate: {
      type: 'string',
      description: 'When the key was last used; null if never used since IAM began tracking',
      nullable: true,
    },
    serviceName: {
      type: 'string',
      description: 'Service the key was last used with, or N/A',
    },
    region: { type: 'string', description: 'Region the key was last used in, or N/A' },
  },
}
