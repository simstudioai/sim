import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { openMeetingSpeechSessionContract } from '@/lib/api/contracts/meeting-speech'
import {
  enforceSpeechSessionRateLimit,
  meetingSpeechRoutePolicy,
} from '@/lib/api/server/meeting-speech-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { openMeetingSpeechSession } from '@/lib/meetings/application/speech'

export const POST = defineInternalJsonRoute({
  ...meetingSpeechRoutePolicy,
  contract: openMeetingSpeechSessionContract,
  operation: openMeetingSpeechSession.operation,
  useCase: openMeetingSpeechSession,
  async mapInput({ params, body }, { principal }) {
    await enforceSpeechSessionRateLimit({
      userId: requirePrincipalSubjectUserId(principal),
      meetingId: params.meetingId,
      track: body.track,
    })
    return { organizationId: params.id, meetingId: params.meetingId, ...body }
  },
})
