import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserActivatedTrigger: TriggerConfig = {
  id: 'okta_user_activated',
  name: 'Okta User Activated',
  provider: 'okta',
  description: 'Trigger workflow when a user is activated in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_activated',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Activated'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_activated'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
