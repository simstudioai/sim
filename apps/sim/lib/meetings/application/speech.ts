import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { requireMeetingUsage } from '@/lib/meetings/billing'
import { MEETING_SPEECH_SESSION_MAX_MS } from '@/lib/meetings/constants'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { remainingRecordingMs } from '@/lib/meetings/recording'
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
    const remainingMs = await remainingRecordingMs(context, input)
    await requireMeetingUsage(context)
    return createSpeechSession(input.track, Math.min(remainingMs, MEETING_SPEECH_SESSION_MAX_MS))
  },
})
