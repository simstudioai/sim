import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserPasswordUpdatedTrigger: TriggerConfig = {
  id: 'okta_user_password_updated',
  name: 'Okta User Password Updated',
  provider: 'okta',
  description: "Trigger workflow when an Okta user's password is updated",
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_password_updated',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Password Updated'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_password_updated'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
