import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfUnmanageComputerParams, JamfUnmanageComputerResponse } from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_UUID_OUTPUT,
  jamfAuthParams,
  jamfConfirmUnmanageParam,
  jamfId,
  jamfOAuth,
  jamfUrl,
  jamfWriteRequest,
  readJamfDeviceAction,
  requireJamfConfirmation,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfUnmanageComputerTool: ToolConfig<
  JamfUnmanageComputerParams,
  JamfUnmanageComputerResponse
> = {
  id: 'jamf_unmanage_computer',
  name: 'Jamf Unmanage Computer',
  description:
    'Remove the MDM profile from one Mac after explicit confirmation, so Jamf Pro can no longer send it commands',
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
    ...jamfConfirmUnmanageParam,
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) => {
      requireJamfConfirmation(params.confirmUnmanage, 'Confirm Unmanage')
      return jamfUrl(
        params.instanceUrl,
        'api',
        `/v4/computers-inventory/${jamfId(params.computerId, 'Computer ID')}/remove-mdm-profile`
      )
    },
  },
  transformResponse: async (response) => {
    return { success: true, output: await readJamfDeviceAction(response) }
  },
  outputs: {
    accepted: JAMF_ACCEPTED_OUTPUT,
    commandUuid: JAMF_COMMAND_UUID_OUTPUT,
  },
}
