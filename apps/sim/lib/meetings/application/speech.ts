import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { loadMeetingReader } from '@/lib/meetings/access'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { checkMeetingUsage } from '@/lib/meetings/billing'
import { MEETING_SPEECH_SESSION_MAX_MS } from '@/lib/meetings/constants'
import { MeetingUsageExceededError } from '@/lib/meetings/errors'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { admitSpeech } from '@/lib/meetings/recording'
import { createSpeechSession, type SpeechTrack } from '@/lib/meetings/speech'

interface SpeechSessionInput {
  organizationId: string
  meetingId: string
  capture: number
  track: SpeechTrack
}

export const openMeetingSpeechSession = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.openSpeechSession,
  authorizeResource: ({ input }: OrganizationUseCaseContext<SpeechSessionInput>) =>
    requireMeetingsEnabled(input.organizationId),
  async execute({ input, context }: OrganizationUseCaseContext<SpeechSessionInput>) {
    const remainingMs = await admitSpeech(await loadMeetingReader(context), input)
    const usage = await checkMeetingUsage(context)
    if (usage.status === 'exceeded') throw new MeetingUsageExceededError(usage.message)
    if (usage.status === 'unavailable') throw new OrchestrationError('unavailable', usage.message)
    return createSpeechSession(input.track, Math.min(remainingMs, MEETING_SPEECH_SESSION_MAX_MS))
  },
})
