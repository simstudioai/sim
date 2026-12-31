import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfListMobileDeviceGroupMembersParams,
  JamfListMobileDeviceGroupMembersResponse,
} from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfId,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

function groupKind(value: unknown): 'smart' | 'static' {
  if (value !== 'smart' && value !== 'static') throw new Error('Group kind must be smart or static')
  return value
}

export const jamfListMobileDeviceGroupMembersTool: ToolConfig<
  JamfListMobileDeviceGroupMembersParams,
  JamfListMobileDeviceGroupMembersResponse
> = {
  id: 'jamf_list_mobile_device_group_members',
  name: 'Jamf List Mobile Device Group Members',
  description: 'List the mobile devices in a smart or static group, one page at a time',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    groupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro group ID (a number)',
    },
    groupKind: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Kind of group: static or smart',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v2/mobile-device-groups/${groupKind(params.groupKind)}-group-membership/${jamfId(params.groupId, 'Group ID')}`,
        jamfPage(params)
      ),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return {
      success: true,
      output: {
        mobileDevices: results.map((device) => ({
          mobileDeviceId: toStringOrNull(device.mobileDeviceId),
          managementId: toStringOrNull(device.managementId),
          displayName: toStringOrNull(device.displayName),
          serialNumber: toStringOrNull(device.serialNumber),
          udid: toStringOrNull(device.udid),
          model: toStringOrNull(device.model),
          osVersion: toStringOrNull(device.osVersion),
          username: toStringOrNull(device.username),
          managed: toBooleanOrNull(device.managed),
        })),
        totalCount,
      },
    }
  },
  outputs: {
    mobileDevices: {
      type: 'array',
      description: 'Members on this page',
      items: {
        type: 'object',
        properties: {
          mobileDeviceId: {
            type: 'string',
            description: 'Jamf Pro mobile device ID',
            nullable: true,
          },
          managementId: {
            type: 'string',
            description: 'Management ID used for MDM commands',
            nullable: true,
          },
          displayName: { type: 'string', description: 'Device name', nullable: true },
          serialNumber: { type: 'string', description: 'Serial number', nullable: true },
          udid: { type: 'string', description: 'UDID', nullable: true },
          model: { type: 'string', description: 'Model', nullable: true },
          osVersion: { type: 'string', description: 'OS version', nullable: true },
          username: { type: 'string', description: 'Assigned username', nullable: true },
          managed: {
            type: 'boolean',
            description: 'Whether Jamf Pro manages the device',
            nullable: true,
          },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
