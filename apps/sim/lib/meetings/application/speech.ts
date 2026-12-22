import type { SpeechSession } from '@sim/speech-protocol'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { loadMeetingReader } from '@/lib/meetings/access'
import { type MeetingInput, requireEnabled } from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { checkMeetingUsage } from '@/lib/meetings/billing'
import { MEETING_SPEECH_SESSION_MAX_MS } from '@/lib/meetings/constants'
import { MeetingUsageExceededError } from '@/lib/meetings/errors'
import { readMeetingKeyterms } from '@/lib/meetings/keyterms'
import { admitSpeech, recordSpeechModel } from '@/lib/meetings/recording'
import { selectRealtimeSpeechAdapter } from '@/lib/speech/realtime'

interface SpeechSessionInput extends MeetingInput {
  capture: number
  track: 'me' | 'others'
  /** The speech protocols the app speaks; absent from apps that speak ElevenLabs' only. */
  protocols?: string[]
}

export const openMeetingSpeechSession = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.openSpeechSession,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<SpeechSessionInput>): Promise<SpeechSession> {
    // A client that cannot speak the provider is refused before any time is admitted or billed.
    const adapter = selectRealtimeSpeechAdapter(input.protocols)
    const admitted = await admitSpeech(await loadMeetingReader(context), input)
    const [usage, keyterms] = await Promise.all([
      checkMeetingUsage(context),
      readMeetingKeyterms(input.meetingId),
    ])
    if (usage.status === 'exceeded') throw new MeetingUsageExceededError(usage.message)
    if (usage.status === 'unavailable') throw new OrchestrationError('unavailable', usage.message)
    const session = await adapter.createSession({
      purpose: 'meeting',
      // Other people are told apart by voice; the owner's own track is one person.
      diarize: input.track === 'others',
      maxMs: Math.min(admitted.remainingMs, MEETING_SPEECH_SESSION_MAX_MS),
      userId: context.userId,
      keyterms,
    })
    // Only a session that opened changes the price: time admitted above was billed at the old one.
    await recordSpeechModel(input.meetingId, {
      from: admitted.sttModel,
      to: adapter.model('meeting', keyterms),
    })
    return session
  },
})
