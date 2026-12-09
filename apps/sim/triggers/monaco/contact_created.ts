import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoContactCreatedTrigger: TriggerConfig = {
  id: 'monaco_contact_created',
  name: 'Monaco Contact Created',
  provider: 'monaco',
  description: 'Trigger workflow when a user or the API creates a contact in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_contact_created',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Contact Created'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_contact_created', {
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
