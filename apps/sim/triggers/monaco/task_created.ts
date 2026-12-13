import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoTaskCreatedTrigger: TriggerConfig = {
  id: 'monaco_task_created',
  name: 'Monaco Task Created',
  provider: 'monaco',
  description: 'Trigger workflow when a task is created in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_task_created',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Task Created'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_task_created'),
  }),

  outputs: buildMonacoRecordOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
