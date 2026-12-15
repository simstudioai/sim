import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfUpdateComputerGroupMembersParams,
  JamfUpdateComputerGroupMembersResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfGroupMembersXml,
  jamfId,
  jamfList,
  jamfOAuth,
  jamfUrl,
  jamfXmlWriteRequest,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Adding a Mac to a static group hands it whatever is scoped to the group, so an agent may change
 * only the groups a person listed on the block.
 */
function allowedGroupId(params: JamfUpdateComputerGroupMembersParams): string {
  const groupId = jamfId(params.groupId, 'Group ID')
  const allowed = jamfList(params.allowedGroupIds, 'Allowed group IDs').map((id) =>
    jamfId(id, 'Each allowed group ID')
  )
  if (!allowed.includes(groupId)) {
    throw new Error(
      `Group ${groupId} is not in Allowed Group IDs, so its members cannot be changed here`
    )
  }
  return groupId
}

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
    allowedGroupIds: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      requiresHumanConfirmation: true,
      description:
        'Comma-separated static group IDs a person allows this operation to change; any other group is refused',
    },
  },
  request: {
    ...jamfXmlWriteRequest,
    method: 'PUT',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'JSSResource', `/computergroups/id/${allowedGroupId(params)}`),
    body: (params) => jamfGroupMembersXml('computer', params.membershipAction, params.deviceIds),
  },
  transformResponse: async () => ({ success: true, output: { updated: true } }),
  outputs: {
    updated: { type: 'boolean', description: 'Jamf Pro saved the group change' },
  },
}
