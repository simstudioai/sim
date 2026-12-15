import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfWebhookTrigger: TriggerConfig = {
  id: 'jamf_webhook',
  name: 'Jamf Pro Webhook (All Events)',
  provider: 'jamf',
  description: 'Trigger workflow when any Jamf Pro webhook arrives',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_webhook',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('the events you want'),
    extraFields: buildJamfExtraFields('jamf_webhook'),
  }),

  outputs: buildJamfOutputs('any'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
