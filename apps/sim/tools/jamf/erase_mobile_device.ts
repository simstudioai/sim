import { filterUndefined } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfEraseMobileDeviceParams, JamfEraseMobileDeviceResponse } from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_UUID_OUTPUT,
  jamfAuthParams,
  jamfConfirmEraseParam,
  jamfId,
  jamfOAuth,
  jamfUrl,
  jamfWriteRequest,
  readJamfDeviceAction,
  requireJamfConfirmation,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfEraseMobileDeviceTool: ToolConfig<
  JamfEraseMobileDeviceParams,
  JamfEraseMobileDeviceResponse
> = {
  id: 'jamf_erase_mobile_device',
  name: 'Jamf Erase Mobile Device',
  description:
    'Permanently erase one mobile device after explicit confirmation. This cannot be undone',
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
    ...jamfConfirmEraseParam,
    preserveDataPlan: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Keep the eSIM data plan',
    },
    disallowProximitySetup: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Skip Proximity Setup on the next start',
    },
    clearActivationLock: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Clear Activation Lock',
    },
    returnToService: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Re-enroll the device by itself after the erase',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) => {
      requireJamfConfirmation(params.confirmErase, 'Confirm Erase')
      return jamfUrl(
        params.instanceUrl,
        'api',
        `/v2/mobile-devices/${jamfId(params.mobileDeviceId, 'Mobile device ID')}/erase`
      )
    },
    body: (params) =>
      filterUndefined({
        preserveDataPlan: params.preserveDataPlan,
        disallowProximitySetup: params.disallowProximitySetup,
        clearActivationLock: params.clearActivationLock,
        returnToService: params.returnToService,
      }),
  },
  transformResponse: async (response) => {
    return { success: true, output: await readJamfDeviceAction(response) }
  },
  outputs: {
    accepted: JAMF_ACCEPTED_OUTPUT,
    commandUuid: JAMF_COMMAND_UUID_OUTPUT,
  },
}
