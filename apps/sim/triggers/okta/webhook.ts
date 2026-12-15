import { OktaIcon } from '@/components/icons'
import {
  buildOktaOutputs,
  buildOktaTriggerFields,
  oktaSetupInstructions,
  oktaTriggerOptions,
} from '@/triggers/okta/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const oktaWebhookTrigger: TriggerConfig = {
  id: 'okta_webhook',
  name: 'Okta User, Group, and App Events',
  provider: 'okta',
  description:
    'Trigger workflow on any Okta user lifecycle, account, group membership, or app assignment event Sim supports',
  version: '1.0.0',
  icon: OktaIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'okta_webhook',
    triggerOptions: oktaTriggerOptions,
    setupInstructions: oktaSetupInstructions('All User, Group, and App Events'),
    fieldsBeforeWebhookUrl: buildOktaTriggerFields('okta_webhook'),
  }),

  outputs: buildOktaOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
