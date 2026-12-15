import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserUnlockedTrigger: TriggerConfig = {
  id: 'okta_user_unlocked',
  name: 'Okta User Account Unlocked',
  provider: 'okta',
  description: 'Trigger workflow when a user account is unlocked automatically (not by an admin)',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_unlocked',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Account Unlocked'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_unlocked'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
