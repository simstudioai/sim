import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoReplyOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoSequenceRepliedTrigger: TriggerConfig = {
  id: 'monaco_sequence_replied',
  name: 'Monaco Sequence Replied',
  provider: 'monaco',
  description: 'Trigger workflow when a contact replies to a sequence in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_sequence_replied',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Sequence Replied'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_sequence_replied'),
  }),

  outputs: buildMonacoReplyOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
