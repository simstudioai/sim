import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserUnsuspendedTrigger: TriggerConfig = {
  id: 'okta_user_unsuspended',
  name: 'Okta User Unsuspended',
  provider: 'okta',
  description: 'Trigger workflow when a suspended user is unsuspended in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_unsuspended',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Unsuspended'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_unsuspended'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
