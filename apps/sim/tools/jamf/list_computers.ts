import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListComputersParams, JamfListComputersResponse } from '@/tools/jamf/types'
import {
  COMPUTER_SECTIONS,
  DEFAULT_COMPUTER_SECTIONS,
  JAMF_COMPUTER_PROPERTIES,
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

export const jamfListComputersTool: ToolConfig<JamfListComputersParams, JamfListComputersResponse> =
  {
    id: 'jamf_list_computers',
    name: 'Jamf List Computers',
    description: 'Search Mac inventory in Jamf Pro, one page at a time',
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
          'Comma-separated inventory sections to return, for example GENERAL,SECURITY (default GENERAL,HARDWARE,OPERATING_SYSTEM,USER_AND_LOCATION)',
      },
      filter: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'RSQL filter, for example hardware.serialNumber=="C02XYZ"',
      },
      sort: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Sort as field:asc or field:desc, comma-separated, for example general.name:asc',
      },
      ...jamfPageParams,
    },
    request: {
      ...jamfReadRequest,
      method: 'GET',
      url: (params) =>
        jamfUrl(params.instanceUrl, 'api', '/v4/computers-inventory', {
          section: jamfSections(params.sections, COMPUTER_SECTIONS, DEFAULT_COMPUTER_SECTIONS),
          filter: jamfText(params.filter),
          sort: jamfText(params.sort),
          ...jamfPage(params),
        }),
    },
    transformResponse: async (response) => {
      const { results, totalCount } = await readJamfPage(response)
      return { success: true, output: { computers: results, totalCount } }
    },
    outputs: {
      computers: {
        type: 'array',
        description: 'Computers on this page',
        items: { type: 'object', properties: JAMF_COMPUTER_PROPERTIES, open: true },
      },
      totalCount: JAMF_TOTAL_OUTPUT,
    },
  }
