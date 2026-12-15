import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserDeactivatedTrigger: TriggerConfig = {
  id: 'okta_user_deactivated',
  name: 'Okta User Deactivated',
  provider: 'okta',
  description: 'Trigger workflow when a user is deactivated in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_deactivated',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Deactivated'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_deactivated'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
