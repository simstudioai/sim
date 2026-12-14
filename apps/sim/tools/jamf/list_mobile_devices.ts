import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListMobileDevicesParams, JamfListMobileDevicesResponse } from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfSections,
  jamfText,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

const MOBILE_DEVICE_SECTIONS = [
  'GENERAL',
  'HARDWARE',
  'USER_AND_LOCATION',
  'PURCHASING',
  'SECURITY',
  'APPLICATIONS',
  'EBOOKS',
  'NETWORK',
  'SERVICE_SUBSCRIPTIONS',
  'CERTIFICATES',
  'PROFILES',
  'USER_PROFILES',
  'PROVISIONING_PROFILES',
  'SHARED_USERS',
  'GROUPS',
  'EXTENSION_ATTRIBUTES',
] as const

const DEFAULT_MOBILE_DEVICE_SECTIONS = ['GENERAL', 'HARDWARE', 'USER_AND_LOCATION'] as const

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
    sections: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated inventory sections to return, for example GENERAL,SECURITY (default GENERAL,HARDWARE,USER_AND_LOCATION)',
    },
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
        section: jamfSections(
          params.sections,
          MOBILE_DEVICE_SECTIONS,
          DEFAULT_MOBILE_DEVICE_SECTIONS
        ),
        filter: jamfText(params.filter),
        sort: jamfText(params.sort),
        ...jamfPage(params),
      }),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return { success: true, output: { mobileDevices: results, totalCount } }
  },
  outputs: {
    mobileDevices: {
      type: 'array',
      description: 'Mobile devices on this page',
      items: {
        type: 'object',
        properties: {
          mobileDeviceId: { type: 'string', description: 'Jamf Pro mobile device ID' },
          deviceType: { type: 'string', description: 'Device type, such as iOS' },
          general: {
            type: 'object',
            description: 'General section, including managementId and displayName',
            open: true,
          },
          hardware: {
            type: 'object',
            description: 'Hardware section, including serialNumber and model',
            open: true,
          },
          userAndLocation: {
            type: 'object',
            description: 'Assigned person and location',
            open: true,
          },
        },
        open: true,
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
