import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfGetComputerParams, JamfGetComputerResponse } from '@/tools/jamf/types'
import {
  JAMF_COMPUTER_PROPERTIES,
  jamfAuthParams,
  jamfComputerSections,
  jamfComputerSectionsParam,
  jamfId,
  jamfOAuth,
  jamfReadRequest,
  jamfRequestedSections,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfGetComputerTool: ToolConfig<JamfGetComputerParams, JamfGetComputerResponse> = {
  id: 'jamf_get_computer',
  name: 'Jamf Get Computer',
  description:
    'Read the inventory record of one Mac: its details, hardware, operating system, and assigned person, plus any other sections asked for',
  version: '1.0.0',
  effect: 'read',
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
    ...jamfComputerSectionsParam,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v4/computers-inventory/${jamfId(params.computerId, 'Computer ID')}`,
        { section: jamfComputerSections(params.sections) }
      ),
  },
  transformResponse: async (response, params) => {
    const sections = jamfComputerSections(params?.sections)
    const computer = jamfRequestedSections(await readJamfRecord(response), sections)
    return { success: true, output: { computer } }
  },
  outputs: {
    computer: {
      type: 'object',
      description: 'Computer inventory record with the requested sections',
      properties: JAMF_COMPUTER_PROPERTIES,
      open: true,
    },
  },
}
