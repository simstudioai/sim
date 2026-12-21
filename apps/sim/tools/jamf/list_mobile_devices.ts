import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListMobileDevicesParams, JamfListMobileDevicesResponse } from '@/tools/jamf/types'
import {
  JAMF_MOBILE_DEVICE_PROPERTIES,
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfMobileDeviceSections,
  jamfMobileDeviceSectionsParam,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfRequestedSections,
  jamfText,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfListMobileDevicesTool: ToolConfig<
  JamfListMobileDevicesParams,
  JamfListMobileDevicesResponse
> = {
  id: 'jamf_list_mobile_devices',
  name: 'Jamf List Mobile Devices',
  description:
    'Search iPhone, iPad, Apple TV, and Vision Pro inventory in Jamf Pro, one page at a time',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    ...jamfMobileDeviceSectionsParam,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'RSQL filter, for example serialNumber=="C02XYZ"',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as field:asc or field:desc, comma-separated, for example displayName:asc',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v2/mobile-devices/detail', {
        section: jamfMobileDeviceSections(params.sections),
        filter: jamfText(params.filter),
        sort: jamfText(params.sort),
        ...jamfPage(params),
      }),
  },
  transformResponse: async (response, params) => {
    const { results, totalCount } = await readJamfPage(response)
    const sections = jamfMobileDeviceSections(params?.sections)
    return {
      success: true,
      output: {
        mobileDevices: results.map((device) => jamfRequestedSections(device, sections)),
        totalCount,
      },
    }
  },
  outputs: {
    mobileDevices: {
      type: 'array',
      description: 'Mobile devices on this page',
      items: {
        type: 'object',
        properties: JAMF_MOBILE_DEVICE_PROPERTIES,
        open: true,
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
