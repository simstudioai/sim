import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserProfileUpdatedTrigger: TriggerConfig = {
  id: 'okta_user_profile_updated',
  name: 'Okta User Profile Updated',
  provider: 'okta',
  description: 'Trigger workflow when a user profile is updated in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_profile_updated',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Profile Updated'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_profile_updated'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
