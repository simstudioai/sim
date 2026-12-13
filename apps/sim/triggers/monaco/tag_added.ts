import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoTagOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoTagAddedTrigger: TriggerConfig = {
  id: 'monaco_tag_added',
  name: 'Monaco Tag Added',
  provider: 'monaco',
  description: 'Trigger workflow when a tag is added to a contact or account in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_tag_added',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Tag Added'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_tag_added'),
  }),

  outputs: buildMonacoTagOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
