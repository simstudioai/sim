import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoDealStageChangedTrigger: TriggerConfig = {
  id: 'monaco_deal_stage_changed',
  name: 'Monaco Deal Stage Changed',
  provider: 'monaco',
  description: 'Trigger workflow when a deal (opportunity) moves to another stage in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_deal_stage_changed',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Deal Stage Changed'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_deal_stage_changed', {
      stage: true,
      customFields: true,
    }),
  }),

  outputs: buildMonacoRecordOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
