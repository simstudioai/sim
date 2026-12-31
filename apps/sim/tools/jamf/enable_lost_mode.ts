import { createJamfMdmCommandTool } from '@/tools/jamf/builders'
import type { JamfEnableLostModeParams } from '@/tools/jamf/types'
import { jamfText } from '@/tools/jamf/utils'

function lostModeOptions(params: JamfEnableLostModeParams): Record<string, unknown> {
  const lostModeMessage = jamfText(params.message)
  const lostModePhone = jamfText(params.phoneNumber)
  if (!lostModeMessage && !lostModePhone) {
    throw new Error('Enter a message or a phone number for the Lock Screen')
  }
  return { lostModeMessage, lostModePhone, lostModeFootnote: jamfText(params.footnote) }
}

export const jamfEnableLostModeTool = createJamfMdmCommandTool<JamfEnableLostModeParams>({
  id: 'jamf_enable_lost_mode',
  name: 'Jamf Enable Lost Mode',
  description: 'Put one supervised iPhone or iPad in Lost Mode',
  commandType: 'ENABLE_LOST_MODE',
  params: {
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
  options: lostModeOptions,
})
