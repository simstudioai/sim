import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoLinkedinConnectionMadeTrigger: TriggerConfig = {
  id: 'monaco_linkedin_connection_made',
  name: 'Monaco LinkedIn Connection Made',
  provider: 'monaco',
  description: 'Trigger workflow when a LinkedIn connection is made in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_linkedin_connection_made',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('LinkedIn Connection Made'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_linkedin_connection_made'),
  }),

  outputs: buildMonacoRecordOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
