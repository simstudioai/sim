import { MonacoIcon } from '@/components/icons'
import {
  buildMonacoRecordOutputs,
  buildMonacoTriggerFields,
  monacoSetupInstructions,
  monacoTriggerOptions,
} from '@/triggers/monaco/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const monacoMeetingTranscriptReadyTrigger: TriggerConfig = {
  id: 'monaco_meeting_transcript_ready',
  name: 'Monaco Meeting Transcript Ready',
  provider: 'monaco',
  description: 'Trigger workflow when a meeting transcript is ready in Monaco',
  version: '1.0.0',
  icon: MonacoIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'monaco_meeting_transcript_ready',
    triggerOptions: monacoTriggerOptions,
    setupInstructions: monacoSetupInstructions('Meeting Transcript Ready'),
    fieldsBeforeWebhookUrl: buildMonacoTriggerFields('monaco_meeting_transcript_ready'),
  }),

  outputs: buildMonacoRecordOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
