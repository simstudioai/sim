import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfLockDeviceParams, JamfLockDeviceResponse } from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_ID_OUTPUT,
  jamfAuthParams,
  jamfConfirmLockParam,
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

/** A Mac locked without a known PIN may have to be erased, so a computer always needs one. */
function lockPin(params: JamfLockDeviceParams): string | undefined {
  const pin = jamfPin(params.unlockPassword)
  if (params.deviceKind === 'mobile') return undefined
  if (params.deviceKind !== 'computer') throw new Error('Device kind must be computer or mobile')
  if (!pin) throw new Error('Enter a six-digit unlock PIN to lock a computer')
  return pin
}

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
      description: 'Management ID (a UUID) from the device record',
    },
    ...jamfConfirmLockParam,
    deviceKind: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Kind of device: computer or mobile. A computer also needs an unlock PIN',
    },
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
    unlockPassword: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'Six-digit PIN that unlocks a Mac; required for a computer. Keep it: without it the Mac may have to be erased',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) => {
      requireJamfConfirmation(params.confirmLock, 'Confirm Lock')
      return jamfUrl(params.instanceUrl, 'api', '/v2/mdm/commands')
    },
    body: (params) =>
      jamfMdmCommand(params.managementId, 'DEVICE_LOCK', {
        message: jamfText(params.message),
        phoneNumber: jamfText(params.phoneNumber),
        pin: lockPin(params),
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
