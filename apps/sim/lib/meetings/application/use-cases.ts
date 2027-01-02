import { AuditAction, AuditResourceType } from '@sim/audit'
import type { SessionPrincipal } from '@sim/auth/principal'
import type { MeetingCallSurface } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { CursorKey, ListSortOrder } from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { recordUseCaseAuditTx } from '@/lib/core/application/authorized-workspace-use-case'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { runDetached } from '@/lib/core/utils/background'
import { defineAuthorizedCredentialUserUseCase } from '@/lib/credentials/application/authorized-user-use-case'
import { loadMeetingReader } from '@/lib/meetings/access'
import { linkStartingEvent } from '@/lib/meetings/application/calendar'
import {
  type MeetingInput,
  type OrganizationInput,
  requireEnabled,
} from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { checkMeetingUsage } from '@/lib/meetings/billing'
import type { CalendarEventReference } from '@/lib/meetings/calendar/events'
import { deliverMeetingDocEvent } from '@/lib/meetings/documents/outbox'
import { MeetingUsageExceededError } from '@/lib/meetings/errors'
import { readMeetingKeyterms } from '@/lib/meetings/keyterms'
import * as recording from '@/lib/meetings/recording'
import { type AudioReport, reportAudio } from '@/lib/meetings/refine/audio'
import { mayRefine } from '@/lib/meetings/refine/gate'
import type { DeclaredAudio } from '@/lib/meetings/refine/schedule'
import { startRefinement } from '@/lib/meetings/refine/start'
import { signAudioUploads } from '@/lib/meetings/refine/storage'
import * as repository from '@/lib/meetings/repository'
import { nameSpeaker, type SpeakerName } from '@/lib/meetings/speakers'
import { startSummary } from '@/lib/meetings/summary/start'
import type { SpeakerTurn } from '@/lib/meetings/voice-names'
import {
  currentRealtimeSpeechModel,
  hasSTTService,
  isElevenLabsSpeech,
} from '@/lib/speech/realtime'

const logger = createLogger('MeetingUseCases')

export const startMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.start,
  authorizeResource: requireEnabled,
  async execute(
    call: OrganizationUseCaseContext<
      OrganizationInput & {
        id: string
        title?: string
        timeZone: string
        deviceId: string
        takeover: boolean
        calendarEvent?: CalendarEventReference
        callNoticePostedIn?: MeetingCallSurface
      }
    >
  ) {
    // Nothing could transcribe it, so it would only look like a recording.
    if (!hasSTTService()) {
      throw new OrchestrationError('unavailable', 'Speech-to-text service is not configured')
    }
    const started = await recording.startRecording(call.context, call.input)
    if (started.isNew)
      runDetached('meeting-calendar-link', () =>
        linkStartingEvent(call, started.recording, call.input.calendarEvent)
      )
    return started.recording
  },
})

export const appendMeetingLines = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.append,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    MeetingInput & {
      lines: recording.TranscriptLine[]
      speakers?: recording.LineSpeaker[]
      speakerNames?: SpeakerName[]
      speakerTurns?: SpeakerTurn[]
    }
  >) {
    return recording.appendLines(await loadMeetingReader(context), input)
  },
})

/** Authorizes keeping who Meet showed speaking as an upload to the recording it found. */
const appendMeetSpeakers = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.append,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<MeetingInput & { turns: recording.ShownSpeaker[] }>) {
    return recording.appendShownSpeakers(context, input)
  },
})

/**
 * Who Google Meet showed speaking, as the browser extension saw it, for the call its owner is
 * recording now, and whether they still are. With no recording, or only a paused or abandoned one,
 * nothing is kept and the extension stops sending. The browser's clock may be off, so each answer
 * tells Sim's, which the extension puts its turns on.
 *
 * A Meet call left open beside the recorded one can show someone speaking too. Those turns only
 * make the evidence less clear, as naming needs one name shown over most of a voice's speech, so
 * they leave voices unnamed rather than misnamed.
 */
export const recordMeetSpeakers = defineAuthorizedCredentialUserUseCase({
  operation: meetingOperations.recordMeetSpeakers,
  async execute({
    principal,
    input,
    request,
  }: {
    principal: SessionPrincipal
    input: { turns: recording.ShownSpeaker[] }
    request?: OrchestrationRequestContext
  }) {
    const now = Date.now()
    const live = await recording.findLiveRecording(principal.userId)
    if (!live) return { recording: false, now }
    const recorded = await appendMeetSpeakers.execute({
      principal,
      request,
      input: {
        organizationId: live.organizationId,
        meetingId: live.id,
        turns: input.turns,
      },
    })
    return { recording: recorded, now }
  },
})

export const recordMeetingHeartbeat = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.heartbeat,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    MeetingInput & { capture: number; status: 'recording' | 'paused' }
  >) {
    const alive = await recording.heartbeat(context, input)
    if (recording.isBillingDue(alive)) {
      // Refused before it is billed, so a recorder that misses the refusal hears it again.
      const usage = await checkMeetingUsage(context)
      if (usage.status === 'exceeded') throw new MeetingUsageExceededError(usage.message)
      await recording.billRecordedTime(alive.id)
    }
    // Only ElevenLabs takes key terms.
    const keyterms = isElevenLabsSpeech() ? await readMeetingKeyterms(alive.id) : undefined
    // Terms that would change what its sessions are billed as wait for its next session.
    const billedAlike = currentRealtimeSpeechModel('meeting', keyterms) === alive.sttModel
    return { ...alive, ...(billedAlike && { keyterms }) }
  },
})

/** Deliberately open with meetings turned off, so a recording in progress can be ended. */
export const stopMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.stop,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    MeetingInput & { capture: number; audio?: { tracks: DeclaredAudio[] } }
  >) {
    const audio = input.audio?.tracks.length && (await mayRefine(context)) ? input.audio.tracks : []
    const stopped = await recording.stopRecording(context, {
      meetingId: input.meetingId,
      capture: input.capture,
      audio,
    })
    // A summary held back for audio starts once that is done, or at its backstop.
    if (stopped.status === 'processing' && !stopped.refinement) startSummary(stopped.id)
    const { refinement } = stopped
    const uploads = refinement
      ? await signAudioUploads(refinement.uploads).catch(async (error: unknown) => {
          // Without URLs the recorder deletes its audio, so the summary goes on now without it.
          logger.error('Could not sign meeting audio uploads', {
            meetingId: stopped.id,
            error: getErrorMessage(error),
          })
          const { abandonRefinement } = await import('@/lib/meetings/refine/run')
          await abandonRefinement(
            {
              meetingId: stopped.id,
              capture: stopped.capture,
              summaryRequestId: refinement.summaryRequestId,
            },
            'not_signed'
          )
          return []
        })
      : null
    return { ...stopped, uploads }
  },
})

export const reportMeetingAudio = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.reportAudio,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput & AudioReport>) {
    const { accepted, ready } = await reportAudio(context, input)
    if (ready) startRefinement(ready)
    return { accepted }
  },
})

export const resumeMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.resume,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    MeetingInput & { capture: number; deviceId: string; callNoticePostedIn?: MeetingCallSurface }
  >) {
    const resumed = await recording.resumeRecording(await loadMeetingReader(context), input)
    return { ...resumed, ...(await recording.freeNumbers(resumed.id)) }
  },
})

export const listMeetings = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.list,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    OrganizationInput & {
      view: repository.MeetingView
      search?: string
      sortOrder?: ListSortOrder
      limit?: number
      cursorKeys?: CursorKey[]
    }
  >) {
    return repository.listMeetings(context, input)
  },
})

export const getMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.get,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput>) {
    return repository.getMeeting(await loadMeetingReader(context), input.meetingId)
  },
})

export const readMeetingTranscript = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.readTranscript,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<MeetingInput & { afterSeq?: number; limit?: number }>) {
    return repository.readTranscript(await loadMeetingReader(context), input)
  },
})

export const renameMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.rename,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput & { title: string }>) {
    await repository.renameMeeting(context, input)
    return repository.getMeeting(await loadMeetingReader(context), input.meetingId)
  },
})

export const nameMeetingSpeaker = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.nameSpeaker,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<MeetingInput & { label: string; name: string | null }>) {
    await nameSpeaker(context, input)
    return repository.getMeeting(await loadMeetingReader(context), input.meetingId)
  },
})

export const deleteMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.delete,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput>) {
    const events = await repository.deleteMeeting(context, input.meetingId)
    runDetached('meeting-documents-retire', () => Promise.all(events.map(deliverMeetingDocEvent)))
  },
  /** Leaves out the title, as sharing does: admins read the audit log but cannot open meetings. */
  projectAudit: ({ input }) => ({
    action: AuditAction.MEETING_DELETED,
    resourceType: AuditResourceType.MEETING,
    resourceId: input.meetingId,
    description: 'Deleted a meeting',
  }),
})

export const restoreMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.restore,
  authorizeResource: requireEnabled,
  async execute({ input, context, principal, request }: OrganizationUseCaseContext<MeetingInput>) {
    const { organizationId, meetingId } = input
    await repository.restoreMeeting(context, meetingId, (tx) =>
      recordUseCaseAuditTx(
        tx,
        { operation: meetingOperations.restore, organizationId, principal, request },
        {
          action: AuditAction.MEETING_RESTORED,
          resourceType: AuditResourceType.MEETING,
          resourceId: meetingId,
          description: 'Restored a deleted meeting',
        }
      )
    )
    return repository.getMeeting(await loadMeetingReader(context), meetingId)
  },
})
