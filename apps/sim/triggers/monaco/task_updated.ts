import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoTaskUpdatedTrigger: TriggerConfig = {
  id: 'monaco_task_updated',
  name: 'Monaco Task Updated',
  provider: 'monaco',
  description: 'Trigger workflow when a task is updated in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_task_updated',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Task Updated'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_task_updated'),
  }),

  outputs: buildMonacoRecordOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
