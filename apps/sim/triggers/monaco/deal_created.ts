import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoDealCreatedTrigger: TriggerConfig = {
  id: 'monaco_deal_created',
  name: 'Monaco Deal Created',
  provider: 'monaco',
  description: 'Trigger workflow when a deal (opportunity) is created in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_deal_created',
    triggerOptions: monacoTriggerOptions,
    includeDropdown: true,
    setupInstructions: monacoSetupInstructions('Deal Created'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_deal_created', { customFields: true }),
  }),

  outputs: buildMonacoRecordOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
