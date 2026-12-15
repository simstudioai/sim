import type {
  IAMListVirtualMfaDevicesParams,
  IAMListVirtualMfaDevicesResponse,
} from '@/tools/iam/types'
import { AWS_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const listVirtualMfaDevicesTool: InternalToolConfig<
  IAMListVirtualMfaDevicesParams,
  IAMListVirtualMfaDevicesResponse
> = {
  id: 'iam_list_virtual_mfa_devices',
  name: 'IAM List Virtual MFA Devices',
  description:
    'List the virtual MFA devices in the AWS account — filter to Unassigned to find devices left behind after their user was deactivated or deleted',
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
    assignmentStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Which devices to list: Assigned, Unassigned, or Any (default Any)',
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
      assignmentStatus: params.assignmentStatus || undefined,
      maxItems: params.maxItems,
      marker: params.marker,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Failed to list virtual MFA devices')
    }

    return {
      success: true,
      output: {
        virtualMfaDevices: data.virtualMfaDevices ?? [],
        isTruncated: data.isTruncated ?? false,
        marker: data.marker ?? null,
        count: data.count ?? 0,
      },
    }
  },

  outputs: {
    virtualMfaDevices: {
      type: 'array',
      description: 'Virtual MFA devices in the account',
      items: {
        type: 'object',
        properties: {
          serialNumber: { type: 'string', description: 'Device serial number (its ARN)' },
          enableDate: {
            type: 'string',
            description: 'Date the device was enabled',
            nullable: true,
          },
          userName: {
            type: 'string',
            description: 'User the device is assigned to; null when unassigned',
            nullable: true,
          },
          userArn: {
            type: 'string',
            description: 'ARN of the user the device is assigned to; null when unassigned',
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
