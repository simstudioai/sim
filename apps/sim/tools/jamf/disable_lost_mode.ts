import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfDisableLostModeParams, JamfDisableLostModeResponse } from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_ID_OUTPUT,
  jamfAuthParams,
  jamfMdmCommand,
  jamfOAuth,
  jamfUrl,
  jamfWriteRequest,
  readJamfMdmCommand,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfDisableLostModeTool: ToolConfig<
  JamfDisableLostModeParams,
  JamfDisableLostModeResponse
> = {
  id: 'jamf_disable_lost_mode',
  name: 'Jamf Disable Lost Mode',
  description: 'Take one device out of Lost Mode',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    managementId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Management ID (a UUID) from the general section of the device record',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) => jamfUrl(params.instanceUrl, 'api', '/v2/mdm/commands'),
    body: (params) => jamfMdmCommand(params.managementId, 'DISABLE_LOST_MODE'),
  },
  transformResponse: async (response) => {
    return { success: true, output: await readJamfMdmCommand(response) }
  },
  outputs: {
    accepted: JAMF_ACCEPTED_OUTPUT,
    commandId: JAMF_COMMAND_ID_OUTPUT,
  },
}
