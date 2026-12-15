import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserLockedTrigger: TriggerConfig = {
  id: 'okta_user_locked',
  name: 'Okta User Account Locked',
  provider: 'okta',
  description: 'Trigger workflow when Okta locks a user account',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_locked',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Account Locked'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_locked'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
