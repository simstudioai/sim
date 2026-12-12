import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserAddedToGroupTrigger: TriggerConfig = {
  id: 'okta_user_added_to_group',
  name: 'Okta User Added to Group',
  provider: 'okta',
  description: 'Trigger workflow when a user is added to a group in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_added_to_group',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Added to Group'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_added_to_group'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
