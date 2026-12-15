import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserAppAssignmentUpdatedTrigger: TriggerConfig = {
  id: 'okta_user_app_assignment_updated',
  name: 'Okta User App Assignment Updated',
  provider: 'okta',
  description: 'Trigger workflow when a user app assignment is updated in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_app_assignment_updated',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User App Assignment Updated'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_app_assignment_updated'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
