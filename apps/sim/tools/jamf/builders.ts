import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfDeviceActionResponse,
  JamfMdmCommandParams,
  JamfMdmCommandResponse,
  JamfUpdateGroupMembersParams,
  JamfUpdateGroupMembersResponse,
} from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_ID_OUTPUT,
  JAMF_COMMAND_UUID_OUTPUT,
  jamfAuthParams,
  jamfGroupMembersXml,
  jamfId,
  jamfList,
  jamfMdmCommand,
  jamfOAuth,
  jamfText,
  jamfUrl,
  jamfWriteRequest,
  jamfXmlWriteRequest,
  readJamfDeviceAction,
  readJamfMdmCommand,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

interface JamfToolIdentity {
  id: string
  name: string
  description: string
}

interface JamfMdmCommandDefinition<P extends JamfMdmCommandParams> extends JamfToolIdentity {
  commandType: string
  params?: ToolConfig<P, JamfMdmCommandResponse>['params']
  /** Extra `commandData` fields; undefined values are dropped. */
  options?: (params: P) => Record<string, unknown>
}

/**
 * Builds a tool that queues one MDM command on one device.
 * @see https://developer.jamf.com/jamf-pro/reference/post_v2-mdm-commands
 */
export function createJamfMdmCommandTool<P extends JamfMdmCommandParams>(
  definition: JamfMdmCommandDefinition<P>
): ToolConfig<P, JamfMdmCommandResponse> {
  const { options } = definition
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.JAMF_ERRORS,
    oauth: jamfOAuth,
    params: {
      ...jamfAuthParams,
      managementId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Management ID (a UUID) from the device record',
      },
      ...definition.params,
    },
    request: {
      ...jamfWriteRequest,
      method: 'POST',
      url: (params) => jamfUrl(params.instanceUrl, 'api', '/v2/mdm/commands'),
      body: (params) =>
        jamfMdmCommand(params.managementId, definition.commandType, options?.(params)),
    },
    transformResponse: async (response) => {
      return { success: true, output: await readJamfMdmCommand(response) }
    },
    outputs: {
      accepted: JAMF_ACCEPTED_OUTPUT,
      commandId: JAMF_COMMAND_ID_OUTPUT,
    },
  }
}

type JamfDeviceType = 'computer' | 'mobile_device'

const GROUP_MEMBERS: Record<
  JamfDeviceType,
  { id: string; title: string; noun: string; groupPath: string }
> = {
  computer: {
    id: 'jamf_update_computer_group_members',
    title: 'Computer',
    noun: 'computer',
    groupPath: 'computergroups',
  },
  mobile_device: {
    id: 'jamf_update_mobile_device_group_members',
    title: 'Mobile Device',
    noun: 'mobile device',
    groupPath: 'mobiledevicegroups',
  },
}

/**
 * The group to change, refused when a person listed allowed groups and this is not one of them.
 * Adding a device to a static group hands it whatever is scoped to the group, so the list bounds
 * which static group this operation may change. A blank list leaves every group open, as before
 * the list existed.
 */
function jamfAllowedGroupId(groupId: unknown, allowedGroupIds: unknown): string {
  const id = jamfId(groupId, 'Group ID')
  if (!jamfText(allowedGroupIds)) return id
  const allowed = jamfList(
    allowedGroupIds,
    'Allowed group IDs',
    'Allowed Group IDs contains no group IDs, so no group can be changed'
  ).map((entry) => jamfId(entry, 'Each allowed group ID'))
  if (!allowed.includes(id)) {
    throw new Error(
      `Group ${id} is not in Allowed Group IDs, so its members cannot be changed here`
    )
  }
  return id
}

/** Builds the tool that adds devices to, or removes them from, a static group of one device type. */
export function createJamfUpdateGroupMembersTool(
  device: JamfDeviceType
): ToolConfig<JamfUpdateGroupMembersParams, JamfUpdateGroupMembersResponse> {
  const group = GROUP_MEMBERS[device]
  return {
    id: group.id,
    name: `Jamf Update ${group.title} Group Members`,
    description: `Add devices to, or remove them from, a static ${group.noun} group without touching its other members`,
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
        description: `Comma-separated Jamf Pro ${group.noun} IDs`,
      },
      allowedGroupIds: {
        type: 'string',
        required: false,
        visibility: 'user-only',
        description:
          'Comma-separated static group IDs this operation may change; any other group is refused. Blank allows any group',
      },
    },
    request: {
      ...jamfXmlWriteRequest,
      method: 'PUT',
      url: (params) =>
        jamfUrl(
          params.instanceUrl,
          'JSSResource',
          `/${group.groupPath}/id/${jamfAllowedGroupId(params.groupId, params.allowedGroupIds)}`
        ),
      body: (params) => jamfGroupMembersXml(device, params.membershipAction, params.deviceIds),
    },
    transformResponse: async () => ({ success: true, output: { updated: true } }),
    outputs: {
      updated: { type: 'boolean', description: 'Jamf Pro saved the group change' },
    },
  }
}

interface JamfUnmanageDefinition<P> extends JamfToolIdentity {
  /** The param holding the device's Jamf Pro ID. */
  idParam: keyof P & string
  idParamDescription: string
  /** Name of the ID in the error for an invalid value. */
  idLabel: string
  path: (deviceId: string) => string
}

/** Builds a tool that stops Jamf Pro managing one device. */
export function createJamfUnmanageTool<P extends { instanceUrl: string; accessToken: string }>(
  definition: JamfUnmanageDefinition<P>
): ToolConfig<P, JamfDeviceActionResponse> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.JAMF_ERRORS,
    oauth: jamfOAuth,
    params: {
      ...jamfAuthParams,
      [definition.idParam]: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: definition.idParamDescription,
      },
    },
    request: {
      ...jamfWriteRequest,
      method: 'POST',
      url: (params) =>
        jamfUrl(
          params.instanceUrl,
          'api',
          definition.path(jamfId(params[definition.idParam], definition.idLabel))
        ),
    },
    transformResponse: async (response) => {
      return { success: true, output: await readJamfDeviceAction(response) }
    },
    outputs: {
      accepted: JAMF_ACCEPTED_OUTPUT,
      commandUuid: JAMF_COMMAND_UUID_OUTPUT,
    },
  }
}
