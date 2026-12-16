import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoMeetingBookedOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoMeetingBookedTrigger: TriggerConfig = {
  id: 'monaco_meeting_booked',
  name: 'Monaco Meeting Booked',
  provider: 'monaco',
  description: 'Trigger workflow when a meeting is booked with an external domain in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_meeting_booked',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Meeting Booked'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_meeting_booked'),
  }),

  outputs: buildMonacoMeetingBookedOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
