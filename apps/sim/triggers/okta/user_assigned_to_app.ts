import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserAssignedToAppTrigger: TriggerConfig = {
  id: 'okta_user_assigned_to_app',
  name: 'Okta User Assigned to App',
  provider: 'okta',
  description: 'Trigger workflow when a user is assigned to an app in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_assigned_to_app',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Assigned to App'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_assigned_to_app'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
