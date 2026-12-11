import { filterUndefined } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfEraseComputerParams, JamfEraseComputerResponse } from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_UUID_OUTPUT,
  jamfAuthParams,
  jamfConfirmEraseParam,
  jamfId,
  jamfOAuth,
  jamfPin,
  jamfUrl,
  jamfWriteRequest,
  readJamfDeviceAction,
  requireJamfConfirmation,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfEraseComputerTool: ToolConfig<JamfEraseComputerParams, JamfEraseComputerResponse> =
  {
    id: 'jamf_erase_computer',
    name: 'Jamf Erase Computer',
    description: 'Permanently erase one Mac after explicit confirmation. This cannot be undone',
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
      ...jamfConfirmEraseParam,
      unlockPassword: {
        type: 'string',
        required: false,
        visibility: 'user-only',
        description:
          'Six-digit PIN that unlocks the Mac afterwards; needed on Macs without Apple silicon or a T2 chip',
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
          `/v4/computers-inventory/${jamfId(params.computerId, 'Computer ID')}/erase`
        )
      },
      body: (params) => filterUndefined({ pin: jamfPin(params.unlockPassword) }),
    },
    transformResponse: async (response) => {
      return { success: true, output: await readJamfDeviceAction(response) }
    },
    outputs: {
      accepted: JAMF_ACCEPTED_OUTPUT,
      commandUuid: JAMF_COMMAND_UUID_OUTPUT,
    },
  }
