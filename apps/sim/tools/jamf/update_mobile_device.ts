import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfUpdateMobileDeviceParams,
  JamfUpdateMobileDeviceResponse,
} from '@/tools/jamf/types'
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
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfUpdateMobileDeviceTool: ToolConfig<
  JamfUpdateMobileDeviceParams,
  JamfUpdateMobileDeviceResponse
> = {
  id: 'jamf_update_mobile_device',
  name: 'Jamf Update Mobile Device',
  description:
    'Change fields on one mobile device, such as its name, asset tag, or assigned person. Blank fields are left unchanged',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    mobileDeviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro mobile device ID (a number)',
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
    enforceName: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Keep the device from being renamed on the device itself',
    },
    extensionAttributes: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of extension attributes to set, for example [{"name":"Owner","type":"STRING","value":["Sales"]}]',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'PATCH',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v2/mobile-devices/${jamfId(params.mobileDeviceId, 'Mobile device ID')}`
      ),
    body: (params) =>
      jamfChanges({
        name: jamfText(params.name),
        enforceName: params.enforceName,
        assetTag: jamfText(params.assetTag),
        siteId: jamfText(params.siteId),
        location: jamfGroup({
          username: jamfText(params.username),
          realName: jamfText(params.realName),
          emailAddress: jamfText(params.email),
          position: jamfText(params.position),
          phoneNumber: jamfText(params.phone),
          departmentId: jamfText(params.departmentId),
          buildingId: jamfText(params.buildingId),
          room: jamfText(params.room),
        }),
        updatedExtensionAttributes: jamfExtensionAttributes(params.extensionAttributes),
      }),
  },
  transformResponse: async (response) => {
    return { success: true, output: { mobileDevice: await readJamfRecord(response) } }
  },
  outputs: {
    mobileDevice: {
      type: 'object',
      description: 'Mobile device record',
      properties: {
        id: { type: 'string', description: 'Jamf Pro mobile device ID' },
        name: { type: 'string', description: 'Device name' },
        serialNumber: { type: 'string', description: 'Serial number' },
        udid: { type: 'string', description: 'UDID' },
        osVersion: { type: 'string', description: 'OS version' },
        managed: { type: 'boolean', description: 'Whether Jamf Pro manages the device' },
        lastInventoryUpdateTimestamp: { type: 'string', description: 'Last inventory update' },
        location: { type: 'object', description: 'Assigned person and location', open: true },
      },
      open: true,
    },
  },
}
