import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserReactivatedTrigger: TriggerConfig = {
  id: 'okta_user_reactivated',
  name: 'Okta User Reactivated',
  provider: 'okta',
  description: 'Trigger workflow when a deactivated user is reactivated in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_reactivated',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Reactivated'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_reactivated'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
