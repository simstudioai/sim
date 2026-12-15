import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserPasswordResetTrigger: TriggerConfig = {
  id: 'okta_user_password_reset',
  name: 'Okta User Password Reset',
  provider: 'okta',
  description: 'Trigger workflow when a user password is reset in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_password_reset',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Password Reset'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_password_reset'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
