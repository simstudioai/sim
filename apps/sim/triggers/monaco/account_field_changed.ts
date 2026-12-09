import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoAccountFieldChangedTrigger: TriggerConfig = {
  id: 'monaco_account_field_changed',
  name: 'Monaco Account Field Changed',
  provider: 'monaco',
  description: 'Trigger workflow when a chosen field changes on an account in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_account_field_changed',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Account Field Changed'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_account_field_changed', {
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
