import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoAccountCreatedTrigger: TriggerConfig = {
  id: 'monaco_account_created',
  name: 'Monaco Account Created',
  provider: 'monaco',
  description: 'Trigger workflow when an account is created in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_account_created',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Account Created'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_account_created', {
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
