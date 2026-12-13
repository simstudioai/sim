import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoMessageOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoMessageReceivedTrigger: TriggerConfig = {
  id: 'monaco_message_received',
  name: 'Monaco Message Received',
  provider: 'monaco',
  description: 'Trigger workflow when an inbound email is received in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_message_received',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Message Received'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_message_received'),
  }),

  outputs: buildMonacoMessageOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
