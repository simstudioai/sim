import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserDeletionInitiatedTrigger: TriggerConfig = {
  id: 'okta_user_deletion_initiated',
  name: 'Okta User Deletion Initiated',
  provider: 'okta',
  description: 'Trigger workflow when deletion of a user starts in Okta',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_user_deletion_initiated',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('User Deletion Initiated'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_user_deletion_initiated'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
