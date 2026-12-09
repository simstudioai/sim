import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoContactFieldChangedTrigger: TriggerConfig = {
  id: 'monaco_contact_field_changed',
  name: 'Monaco Contact Field Changed',
  provider: 'monaco',
  description: 'Trigger workflow when a chosen field changes on a contact in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_contact_field_changed',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Contact Field Changed'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_contact_field_changed', {
      field: true,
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
