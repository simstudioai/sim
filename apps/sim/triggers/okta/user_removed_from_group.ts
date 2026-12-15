import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserRemovedFromGroupTrigger: TriggerConfig = {
  id: 'okta_user_removed_from_group',
  name: 'Okta User Removed from Group',
  provider: 'okta',
  description: 'Trigger workflow when a user is removed from a group in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_removed_from_group',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Removed from Group'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_removed_from_group'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
