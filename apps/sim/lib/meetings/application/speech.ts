import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { meetingOperations } from '@/lib/meetings/application/operations'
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
    return createSpeechSession(input.track, Math.ceil(remainingMs / 1_000))
  },
})
