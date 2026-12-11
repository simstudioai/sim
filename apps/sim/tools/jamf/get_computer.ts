import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfGetComputerParams, JamfGetComputerResponse } from '@/tools/jamf/types'
import {
  JAMF_COMPUTER_PROPERTIES,
  jamfAuthParams,
  jamfId,
  jamfOAuth,
  jamfReadRequest,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfGetComputerTool: ToolConfig<JamfGetComputerParams, JamfGetComputerResponse> = {
  id: 'jamf_get_computer',
  name: 'Jamf Get Computer',
  description: 'Read the full inventory record of one Mac',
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
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v4/computers-inventory-detail/${jamfId(params.computerId, 'Computer ID')}`
      ),
  },
  transformResponse: async (response) => {
    return { success: true, output: { computer: await readJamfRecord(response) } }
  },
  outputs: {
    computer: {
      type: 'object',
      description: 'Computer inventory record with every section',
      properties: JAMF_COMPUTER_PROPERTIES,
      open: true,
    },
  },
}
