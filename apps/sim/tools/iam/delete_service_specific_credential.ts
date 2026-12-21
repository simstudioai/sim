import type {
  IAMDeleteServiceSpecificCredentialParams,
  IAMMessageResponse,
} from '@/tools/iam/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const deleteServiceSpecificCredentialTool: InternalToolConfig<
  IAMDeleteServiceSpecificCredentialParams,
  IAMMessageResponse
> = {
  id: 'iam_delete_service_specific_credential',
  name: 'IAM Delete Service-Specific Credential',
  description:
    'Delete a service-specific credential, such as a CodeCommit Git credential, from an IAM user',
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
      description:
        'The name of the IAM user. Required so the call never falls back to the user the credential belongs to',
    },
    serviceSpecificCredentialId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the service-specific credential to delete',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      userName: params.userName,
      serviceSpecificCredentialId: params.serviceSpecificCredentialId,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Failed to delete service-specific credential')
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
