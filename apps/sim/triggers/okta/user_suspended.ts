import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserSuspendedTrigger: TriggerConfig = {
  id: 'okta_user_suspended',
  name: 'Okta User Suspended',
  provider: 'okta',
  description: 'Trigger workflow when a user is suspended in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_suspended',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Suspended'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_suspended'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
