import type {
  CrowdStrikeGetHostDetailsParams,
  CrowdStrikeGetHostDetailsResponse,
} from '@/tools/crowdstrike/types'
import {
  CROWDSTRIKE_CREDENTIAL_OAUTH,
  savedCredentialTokenParam,
} from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

const nullableString = (description: string) => ({
  type: 'string' as const,
  description,
  optional: true,
})

const stringArray = (description: string) => ({
  type: 'array' as const,
  description,
  items: { type: 'string' as const },
})

export const crowdstrikeGetHostDetailsTool: InternalToolConfig<
  CrowdStrikeGetHostDetailsParams,
  CrowdStrikeGetHostDetailsResponse
> = {
  id: 'crowdstrike_get_host_details',
  name: 'CrowdStrike Get Host Details',
  description:
    'Get CrowdStrike Falcon host records for one or more host agent IDs (POST /devices/entities/devices/v2), including hostname, status, platform, IP addresses, and last-seen time. Requires the "Hosts: Read" API scope.',
  version: '1.0.0',
  effect: 'read',
  oauth: CROWDSTRIKE_CREDENTIAL_OAUTH,

  params: {
    clientId: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'CrowdStrike Falcon API client ID',
    },
    clientSecret: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'CrowdStrike Falcon API client secret',
    },
    cloud: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'CrowdStrike Falcon cloud region',
    },
    accessToken: savedCredentialTokenParam('CrowdStrike'),
    deviceIds: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description: 'JSON array of CrowdStrike host agent IDs (up to 5000)',
    },
  },

  operation: {
    input: (params) => ({
      cloud: params.cloud,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      accessToken: params.accessToken,
      deviceIds: params.deviceIds,
      operation: 'crowdstrike_get_host_details',
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()

    if (!response.ok || data.success === false) {
      throw new Error(data.error || 'Failed to fetch CrowdStrike host details')
    }

    return {
      success: true,
      output: data.output,
    }
  },

  outputs: {
    devices: {
      type: 'array',
      description: 'CrowdStrike host records',
      items: {
        type: 'object',
        properties: {
          deviceId: nullableString('Host agent ID (AID)'),
          cid: nullableString('Customer ID the host belongs to'),
          hostname: nullableString('Hostname'),
          status: nullableString('Host status reported by Falcon'),
          platformName: nullableString('Operating system platform'),
          osVersion: nullableString('Operating system version'),
          osProductName: nullableString('Operating system product name'),
          productTypeDesc: nullableString('Host type description'),
          agentVersion: nullableString('Falcon sensor version'),
          localIp: nullableString('Local IP address'),
          externalIp: nullableString('External IP address'),
          connectionIp: nullableString('IP address of the active connection'),
          macAddress: nullableString('MAC address'),
          machineDomain: nullableString('Machine domain'),
          ou: stringArray('Organizational units'),
          siteName: nullableString('Active Directory site name'),
          serialNumber: nullableString('Hardware serial number'),
          systemManufacturer: nullableString('Hardware manufacturer'),
          systemProductName: nullableString('Hardware product name'),
          lastLoginUser: nullableString('Last user to log in'),
          email: nullableString('Email address associated with the host'),
          hostHiddenStatus: nullableString('Whether the host is hidden in the Falcon console'),
          reducedFunctionalityMode: nullableString('Reduced functionality mode state'),
          groups: stringArray('Host group IDs the host belongs to'),
          tags: stringArray('Sensor and Falcon grouping tags'),
          firstSeen: nullableString('When Falcon first saw the host'),
          lastSeen: nullableString('When Falcon last saw the host'),
          modifiedTimestamp: nullableString('When the host record last changed'),
        },
      },
    },
    count: {
      type: 'number',
      description: 'Number of host records returned',
    },
    errors: {
      type: 'array',
      description: 'Errors CrowdStrike returned alongside a partially successful response',
      optional: true,
      items: {
        type: 'object',
        properties: {
          code: { type: 'number', description: 'CrowdStrike error code', optional: true },
          id: { type: 'string', description: 'Identifier the error applies to', optional: true },
          message: { type: 'string', description: 'Error message', optional: true },
        },
      },
    },
  },
}
