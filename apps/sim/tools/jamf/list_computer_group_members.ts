import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfListComputerGroupMembersParams,
  JamfListComputerGroupMembersResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfClassicList,
  jamfClassicRecord,
  jamfId,
  jamfOAuth,
  jamfReadRequest,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfListComputerGroupMembersTool: ToolConfig<
  JamfListComputerGroupMembersParams,
  JamfListComputerGroupMembersResponse
> = {
  id: 'jamf_list_computer_group_members',
  name: 'Jamf List Computer Group Members',
  description: 'List the Macs in a smart or static computer group',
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
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'JSSResource',
        `/computergroups/id/${jamfId(params.groupId, 'Group ID')}`
      ),
  },
  transformResponse: async (response) => {
    const group = jamfClassicRecord(await readJamfRecord(response), 'computer_group')
    return {
      success: true,
      output: {
        group: {
          id: toNumberOrNull(group.id),
          name: toStringOrNull(group.name),
          isSmart: toBooleanOrNull(group.is_smart),
        },
        computers: jamfClassicList(group.computers, 'computer').map((computer) => ({
          id: toNumberOrNull(computer.id),
          name: toStringOrNull(computer.name),
          serialNumber: toStringOrNull(computer.serial_number),
          macAddress: toStringOrNull(computer.mac_address),
        })),
      },
    }
  },
  outputs: {
    group: {
      type: 'object',
      description: 'The group',
      properties: {
        id: { type: 'number', description: 'Group ID', nullable: true },
        name: { type: 'string', description: 'Group name', nullable: true },
        isSmart: {
          type: 'boolean',
          description: 'Whether membership is calculated',
          nullable: true,
        },
      },
    },
    computers: {
      type: 'array',
      description: 'Computers in the group',
      items: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Jamf Pro computer ID', nullable: true },
          name: { type: 'string', description: 'Computer name', nullable: true },
          serialNumber: { type: 'string', description: 'Serial number', nullable: true },
          macAddress: { type: 'string', description: 'MAC address', nullable: true },
        },
      },
    },
  },
}
