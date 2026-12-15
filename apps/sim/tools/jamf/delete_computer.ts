import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfDeleteComputerParams, JamfDeleteComputerResponse } from '@/tools/jamf/types'
import { jamfAuthParams, jamfId, jamfOAuth, jamfUrl, jamfWriteRequest } from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfDeleteComputerTool: ToolConfig<
  JamfDeleteComputerParams,
  JamfDeleteComputerResponse
> = {
  id: 'jamf_delete_computer',
  name: 'Jamf Delete Computer',
  description:
    'Delete one computer record from Jamf Pro inventory. This does not erase the Mac; needs the Delete Computers privilege.',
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
  },
  request: {
    ...jamfWriteRequest,
    method: 'DELETE',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v4/computers-inventory/${jamfId(params.computerId, 'Computer ID')}`
      ),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Jamf Pro removed the computer record' },
  },
}
