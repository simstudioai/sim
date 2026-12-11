import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfUnmanageMobileDeviceParams,
  JamfUnmanageMobileDeviceResponse,
} from '@/tools/jamf/types'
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

export const jamfUnmanageMobileDeviceTool: ToolConfig<
  JamfUnmanageMobileDeviceParams,
  JamfUnmanageMobileDeviceResponse
> = {
  id: 'jamf_unmanage_mobile_device',
  name: 'Jamf Unmanage Mobile Device',
  description:
    'Stop managing one mobile device after explicit confirmation, removing its profiles and managed apps',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    mobileDeviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro mobile device ID (a number)',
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
        `/v2/mobile-devices/${jamfId(params.mobileDeviceId, 'Mobile device ID')}/unmanage`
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
