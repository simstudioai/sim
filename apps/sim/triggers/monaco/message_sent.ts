import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoMessageOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoMessageSentTrigger: TriggerConfig = {
  id: 'monaco_message_sent',
  name: 'Monaco Message Sent',
  provider: 'monaco',
  description: 'Trigger workflow when an outbound email is sent in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_message_sent',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Message Sent'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_message_sent'),
  }),

  outputs: buildMonacoMessageOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
