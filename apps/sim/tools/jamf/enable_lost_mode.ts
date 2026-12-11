import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfEnableLostModeParams, JamfEnableLostModeResponse } from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_ID_OUTPUT,
  jamfAuthParams,
  jamfConfirmParam,
  jamfMdmCommand,
  jamfOAuth,
  jamfText,
  jamfUrl,
  jamfWriteRequest,
  readJamfMdmCommand,
  requireJamfConfirmation,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

function lostModeOptions(params: JamfEnableLostModeParams): Record<string, unknown> {
  const lostModeMessage = jamfText(params.message)
  const lostModePhone = jamfText(params.phoneNumber)
  if (!lostModeMessage && !lostModePhone) {
    throw new Error('Enter a message or a phone number for the Lock Screen')
  }
  return { lostModeMessage, lostModePhone, lostModeFootnote: jamfText(params.footnote) }
}

export const jamfEnableLostModeTool: ToolConfig<
  JamfEnableLostModeParams,
  JamfEnableLostModeResponse
> = {
  id: 'jamf_enable_lost_mode',
  name: 'Jamf Enable Lost Mode',
  description: 'Put one supervised iPhone or iPad in Lost Mode after explicit confirmation',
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
      description: 'Lock Screen message; enter this or a phone number',
    },
    phoneNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Lock Screen phone number; enter this or a message',
    },
    footnote: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text at the bottom of the Lock Screen',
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
      jamfMdmCommand(params.managementId, 'ENABLE_LOST_MODE', lostModeOptions(params)),
  },
  transformResponse: async (response) => {
    return { success: true, output: await readJamfMdmCommand(response) }
  },
  outputs: {
    accepted: JAMF_ACCEPTED_OUTPUT,
    commandId: JAMF_COMMAND_ID_OUTPUT,
  },
}
