import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfUpdateComputerParams, JamfUpdateComputerResponse } from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfChanges,
  jamfExtensionAttributes,
  jamfGroup,
  jamfId,
  jamfOAuth,
  jamfText,
  jamfUrl,
  jamfWriteRequest,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfUpdateComputerTool: ToolConfig<
  JamfUpdateComputerParams,
  JamfUpdateComputerResponse
> = {
  id: 'jamf_update_computer',
  name: 'Jamf Update Computer',
  description:
    'Change inventory fields on one Mac, such as its name, asset tag, or assigned person. Blank fields are left unchanged',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    computerId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro computer ID (a number)',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New device name',
    },
    assetTag: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Asset tag',
    },
    siteId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Site ID to move the device to',
    },
    username: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Assigned username',
    },
    realName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Full name of the assigned person',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email of the assigned person',
    },
    position: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Job title of the assigned person',
    },
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Phone number of the assigned person',
    },
    departmentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Department ID',
    },
    buildingId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Building ID',
    },
    room: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Room',
    },
    extensionAttributes: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of extension attributes to set, for example [{"definitionId":"12","values":["Sales"]}]',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'PATCH',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v4/computers-inventory-detail/${jamfId(params.computerId, 'Computer ID')}`
      ),
    body: (params) =>
      jamfChanges({
        general: jamfGroup({
          name: jamfText(params.name),
          assetTag: jamfText(params.assetTag),
          siteId: jamfText(params.siteId),
        }),
        userAndLocation: jamfGroup({
          username: jamfText(params.username),
          realname: jamfText(params.realName),
          email: jamfText(params.email),
          position: jamfText(params.position),
          phone: jamfText(params.phone),
          departmentId: jamfText(params.departmentId),
          buildingId: jamfText(params.buildingId),
          room: jamfText(params.room),
        }),
        extensionAttributes: jamfExtensionAttributes(params.extensionAttributes),
      }),
  },
  transformResponse: async (response) => {
    return { success: true, output: { updated: response.ok } }
  },
  outputs: {
    updated: { type: 'boolean', description: 'Jamf Pro saved the change' },
  },
}
