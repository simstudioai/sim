import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfUpdateMobileDeviceParams,
  JamfUpdateMobileDeviceResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfChanges,
  jamfDeviceFieldParams,
  jamfExtensionAttributes,
  jamfGroup,
  jamfId,
  jamfOAuth,
  jamfText,
  jamfUrl,
  jamfWriteRequest,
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
    ...jamfDeviceFieldParams,
    enforceName: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'true to have Jamf Pro restore the device name each time the device checks in (supervised devices only), false to stop doing so. Leave it out to keep the current setting',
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
        enforceName: toBooleanFromInput(params.enforceName),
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
  transformResponse: async () => ({ success: true, output: { updated: true } }),
  outputs: {
    updated: { type: 'boolean', description: 'Jamf Pro saved the change' },
  },
}
