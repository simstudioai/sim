import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListComputersParams, JamfListComputersResponse } from '@/tools/jamf/types'
import {
  JAMF_COMPUTER_PROPERTIES,
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfComputerSections,
  jamfComputerSectionsParam,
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
      ...jamfComputerSectionsParam,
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
          section: jamfComputerSections(params.sections),
          filter: jamfText(params.filter),
          sort: jamfText(params.sort),
          ...jamfPage(params),
        }),
    },
    transformResponse: async (response, params) => {
      const { results, totalCount } = await readJamfPage(response)
      const sections = jamfComputerSections(params?.sections)
      return {
        success: true,
        output: {
          computers: results.map((computer) => jamfRequestedSections(computer, sections)),
          totalCount,
        },
      }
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
