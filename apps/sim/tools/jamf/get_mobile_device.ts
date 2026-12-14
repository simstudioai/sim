import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfGetMobileDeviceParams, JamfGetMobileDeviceResponse } from '@/tools/jamf/types'
import {
  JAMF_MOBILE_DEVICE_PROPERTIES,
  jamfAuthParams,
  jamfId,
  jamfMobileDeviceSections,
  jamfMobileDeviceSectionsParam,
  jamfOAuth,
  jamfReadRequest,
  jamfRequestedSections,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfGetMobileDeviceTool: ToolConfig<
  JamfGetMobileDeviceParams,
  JamfGetMobileDeviceResponse
> = {
  id: 'jamf_get_mobile_device',
  name: 'Jamf Get Mobile Device',
  description:
    'Read the inventory record of one iPhone, iPad, Apple TV, or Vision Pro: its details, hardware, and assigned person, plus any other sections asked for',
  version: '1.0.0',
  effect: 'read',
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
    ...jamfMobileDeviceSectionsParam,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    /** Reading one device by its own path always returns every section; only the list narrows. */
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v2/mobile-devices/detail', {
        section: jamfMobileDeviceSections(params.sections),
        filter: `mobileDeviceId=="${jamfId(params.mobileDeviceId, 'Mobile device ID')}"`,
        'page-size': 1,
      }),
  },
  transformResponse: async (response, params) => {
    const { results } = await readJamfPage(response)
    const id = jamfId(params?.mobileDeviceId, 'Mobile device ID')
    const device = results.find((result) => String(result.mobileDeviceId) === id)
    if (!device) throw new Error('Jamf Pro has no mobile device with that ID')
    const sections = jamfMobileDeviceSections(params?.sections)
    return { success: true, output: { mobileDevice: jamfRequestedSections(device, sections) } }
  },
  outputs: {
    mobileDevice: {
      type: 'object',
      description: 'Mobile device record with the requested sections',
      properties: JAMF_MOBILE_DEVICE_PROPERTIES,
      open: true,
    },
  },
}
