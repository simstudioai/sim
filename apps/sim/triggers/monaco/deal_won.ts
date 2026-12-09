import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoDealWonTrigger: TriggerConfig = {
  id: 'monaco_deal_won',
  name: 'Monaco Deal Won',
  provider: 'monaco',
  description: 'Trigger workflow when a deal (opportunity) is won in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_deal_won',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Deal Won'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_deal_won', { customFields: true }),
  }),

  outputs: buildMonacoRecordOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
