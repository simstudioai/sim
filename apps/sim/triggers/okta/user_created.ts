import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserCreatedTrigger: TriggerConfig = {
  id: 'okta_user_created',
  name: 'Okta User Created',
  provider: 'okta',
  description: 'Trigger workflow when a user is created in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_created',
    triggerOptions: oktaTriggerOptions,
    includeDropdown: true,
    setupInstructions: oktaSetupInstructions('User Created'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_created'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
