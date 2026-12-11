import type { CursorKey } from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { loadMeetingReader } from '@/lib/meetings/access'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'
import * as recording from '@/lib/meetings/recording'
import * as repository from '@/lib/meetings/repository'
import { startSummary } from '@/lib/meetings/summary/start'

interface OrganizationInput {
  organizationId: string
}
interface MeetingInput extends OrganizationInput {
  meetingId: string
}

const requireEnabled = <I extends OrganizationInput>({ input }: OrganizationUseCaseContext<I>) =>
  requireMeetingsEnabled(input.organizationId)

/** The name a meeting has until it is given one. */
function defaultTitle(timeZone: string): string {
  const when = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date())
  return `Meeting on ${when}`
}

export const startMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.start,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    OrganizationInput & {
      id: string
      title?: string
      timeZone: string
      deviceId: string
      takeover: boolean
    }
  >) {
    return recording.startRecording(context, {
      ...input,
      title: input.title ?? defaultTitle(input.timeZone),
    })
  },
})

export const appendMeetingLines = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.append,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    MeetingInput & { lines: recording.TranscriptLine[]; speakers?: recording.LineSpeaker[] }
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
    return recording.heartbeat(context, input)
  },
})

/** Deliberately open with meetings turned off, so a recording in progress can be ended. */
export const stopMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.stop,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<MeetingInput & { capture: number }>) {
    const stopped = await recording.stopRecording(context, input)
    if (stopped.status === 'processing') startSummary(stopped.id)
    return stopped
  },
})

export const resumeMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.resume,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<MeetingInput & { capture: number; deviceId: string }>) {
    return recording.resumeRecording(await loadMeetingReader(context), input)
  },
})

export const listMeetings = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.list,
  authorizeResource: requireEnabled,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    OrganizationInput & { view: repository.MeetingView; cursorKeys?: CursorKey[] }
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
  }: OrganizationUseCaseContext<MeetingInput & { afterSeq?: number }>) {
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

export const deleteMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.delete,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput>) {
    await repository.deleteMeeting(context, input.meetingId)
  },
})

export const restoreMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.restore,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput>) {
    await repository.restoreMeeting(context, input.meetingId)
    return repository.getMeeting(await loadMeetingReader(context), input.meetingId)
  },
})
