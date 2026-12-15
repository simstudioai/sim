import type { IAMDeactivateMfaDeviceParams, IAMMessageResponse } from '@/tools/iam/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const deactivateMfaDeviceTool: InternalToolConfig<
  IAMDeactivateMfaDeviceParams,
  IAMMessageResponse
> = {
  id: 'iam_deactivate_mfa_device',
  name: 'IAM Deactivate MFA Device',
  description:
    'Deactivate an MFA device and remove it from its IAM user. A virtual device still exists afterwards; delete it with Delete Virtual MFA Device',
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
    serialNumber: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Serial number of the MFA device; for a virtual device, its ARN',
    },
  },

  operation: {
    input: (params) => ({
      region: params.region,
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
      userName: params.userName,
      serialNumber: params.serialNumber,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Failed to deactivate MFA device')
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
