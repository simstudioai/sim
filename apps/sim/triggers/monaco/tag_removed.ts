import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoTagOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoTagRemovedTrigger: TriggerConfig = {
  id: 'monaco_tag_removed',
  name: 'Monaco Tag Removed',
  provider: 'monaco',
  description: 'Trigger workflow when a tag is removed from a contact or account in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_tag_removed',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Tag Removed'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_tag_removed'),
  }),

  outputs: buildMonacoTagOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
