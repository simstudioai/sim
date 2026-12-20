import { AuditAction, AuditResourceType } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { CursorKey, ListSortOrder } from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { recordUseCaseAuditTx } from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { runDetached } from '@/lib/core/utils/background'
import { loadMeetingReader } from '@/lib/meetings/access'
import { linkStartingEvent } from '@/lib/meetings/application/calendar'
import {
  type MeetingInput,
  type OrganizationInput,
  requireEnabled,
} from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { checkMeetingUsage } from '@/lib/meetings/billing'
import { deliverMeetingDocEvent } from '@/lib/meetings/documents/outbox'
import { MeetingUsageExceededError } from '@/lib/meetings/errors'
import { readMeetingKeyterms } from '@/lib/meetings/keyterms'
import * as recording from '@/lib/meetings/recording'
import { type AudioReport, reportAudio } from '@/lib/meetings/refine/audio'
import { isBatchRefinementAvailable } from '@/lib/meetings/refine/availability'
import type { DeclaredAudio } from '@/lib/meetings/refine/schedule'
import { startRefinement } from '@/lib/meetings/refine/start'
import { signAudioUploads } from '@/lib/meetings/refine/storage'
import * as repository from '@/lib/meetings/repository'
import { loadMeetingSettings } from '@/lib/meetings/settings'
import { nameSpeaker, type SpeakerName } from '@/lib/meetings/speakers'
import { startSummary } from '@/lib/meetings/summary/start'
import { currentRealtimeSpeechModel, hasSTTService } from '@/lib/speech/realtime'

const logger = createLogger('MeetingUseCases')

/**
 * Whether a capture the recorder kept audio of may be transcribed again: the deployment can, the
 * organization wants it, and it has usage left to pay for it. Any doubt is no, so that a Stop,
 * which is open even with meetings turned off, never fails for it.
 */
async function mayRefine(actor: { userId: string; organizationId: string }): Promise<boolean> {
  try {
    if (!isBatchRefinementAvailable()) return false
    const settings = await loadMeetingSettings(actor.organizationId)
    if (!settings.transcriptRefinement) return false
    return (await checkMeetingUsage(actor)).status === 'ok'
  } catch (error) {
    logger.warn('Could not tell whether a meeting may be transcribed again', {
      error: getErrorMessage(error),
    })
    return false
  }
}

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
      }
    >
  ) {
    // Nothing could transcribe it, so it would only look like a recording.
    if (!hasSTTService()) {
      throw new OrchestrationError('unavailable', 'Speech-to-text service is not configured')
    }
    const started = await recording.startRecording(call.context, call.input)
    if (started.isNew)
      runDetached('meeting-calendar-link', () => linkStartingEvent(call, started.recording))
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
    }
  >) {
    return recording.appendLines(await loadMeetingReader(context), input)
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
    const keyterms = await readMeetingKeyterms(alive.id)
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
  }: OrganizationUseCaseContext<MeetingInput & { capture: number; deviceId: string }>) {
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
