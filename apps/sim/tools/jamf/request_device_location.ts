import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfRequestDeviceLocationParams,
  JamfRequestDeviceLocationResponse,
} from '@/tools/jamf/types'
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

/** @see https://developer.jamf.com/jamf-pro/reference/post_v2-mdm-commands */
export const jamfRequestDeviceLocationTool: ToolConfig<
  JamfRequestDeviceLocationParams,
  JamfRequestDeviceLocationResponse
> = {
  id: 'jamf_request_device_location',
  name: 'Jamf Request Device Location',
  description:
    'Ask an iPhone or iPad in Lost Mode for its location. Once it answers, the location is in the SECURITY section of the device record (lostModeLocation)',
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
      description: 'Management ID (a UUID) from the device record',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) => jamfUrl(params.instanceUrl, 'api', '/v2/mdm/commands'),
    body: (params) => jamfMdmCommand(params.managementId, 'DEVICE_LOCATION'),
  },
  transformResponse: async (response) => {
    return { success: true, output: await readJamfMdmCommand(response) }
  },
  outputs: {
    accepted: JAMF_ACCEPTED_OUTPUT,
    commandId: JAMF_COMMAND_ID_OUTPUT,
  },
}
