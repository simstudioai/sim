import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserUnlockedByAdminTrigger: TriggerConfig = {
  id: 'okta_user_unlocked_by_admin',
  name: 'Okta User Account Unlocked by Admin',
  provider: 'okta',
  description: 'Trigger workflow when an admin unlocks a user account in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_unlocked_by_admin',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Account Unlocked by Admin'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_unlocked_by_admin'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
