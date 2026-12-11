import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfLockDeviceParams, JamfLockDeviceResponse } from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_ID_OUTPUT,
  jamfAuthParams,
  jamfConfirmParam,
  jamfMdmCommand,
  jamfOAuth,
  jamfPin,
  jamfText,
  jamfUrl,
  jamfWriteRequest,
  readJamfMdmCommand,
  requireJamfConfirmation,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfLockDeviceTool: ToolConfig<JamfLockDeviceParams, JamfLockDeviceResponse> = {
  id: 'jamf_lock_device',
  name: 'Jamf Lock Device',
  description:
    'Lock one device after explicit confirmation. A locked Mac restarts and needs the PIN to unlock',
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
    ...jamfConfirmParam,
    message: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Message shown on the locked device',
    },
    phoneNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Phone number shown on the locked device',
    },
    pin: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'Six-digit PIN that unlocks a Mac. Keep it: without it the Mac may have to be erased',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) => {
      requireJamfConfirmation(params.confirmAction)
      return jamfUrl(params.instanceUrl, 'api', '/v2/mdm/commands')
    },
    body: (params) =>
      jamfMdmCommand(params.managementId, 'DEVICE_LOCK', {
        message: jamfText(params.message),
        phoneNumber: jamfText(params.phoneNumber),
        pin: jamfPin(params.pin),
      }),
  },
  transformResponse: async (response) => {
    return { success: true, output: await readJamfMdmCommand(response) }
  },
  outputs: {
    accepted: JAMF_ACCEPTED_OUTPUT,
    commandId: JAMF_COMMAND_ID_OUTPUT,
  },
}
