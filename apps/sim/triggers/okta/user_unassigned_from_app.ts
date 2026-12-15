import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserUnassignedFromAppTrigger: TriggerConfig = {
  id: 'okta_user_unassigned_from_app',
  name: 'Okta User Unassigned from App',
  provider: 'okta',
  description: 'Trigger workflow when a user is unassigned from an app in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_unassigned_from_app',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Unassigned from App'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_unassigned_from_app'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
