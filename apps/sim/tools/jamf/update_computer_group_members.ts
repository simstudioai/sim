import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfUpdateComputerGroupMembersParams,
  JamfUpdateComputerGroupMembersResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfGroupMembersXml,
  jamfId,
  jamfOAuth,
  jamfUrl,
  jamfXmlWriteRequest,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfUpdateComputerGroupMembersTool: ToolConfig<
  JamfUpdateComputerGroupMembersParams,
  JamfUpdateComputerGroupMembersResponse
> = {
  id: 'jamf_update_computer_group_members',
  name: 'Jamf Update Computer Group Members',
  description:
    'Add devices to, or remove them from, a static computer group without touching its other members',
  version: '1.0.0',
  effect: 'write',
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
    membershipAction: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Whether to add or remove the devices: add or remove',
    },
    deviceIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated Jamf Pro computer IDs',
    },
  },
  request: {
    ...jamfXmlWriteRequest,
    method: 'PUT',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'JSSResource',
        `/computergroups/id/${jamfId(params.groupId, 'Group ID')}`
      ),
    body: (params) => jamfGroupMembersXml('computer', params.membershipAction, params.deviceIds),
  },
  transformResponse: async (response) => {
    return { success: true, output: { updated: response.ok } }
  },
  outputs: {
    updated: { type: 'boolean', description: 'Jamf Pro saved the group change' },
  },
}
