'use client'

import { type ReactNode, useState } from 'react'
import { Chip, ChipConfirmModal, toast } from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import { LoadingStatus } from '@/components/ui'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { MEETING_MIN_SPEECH_MS } from '@/lib/meetings/constants'
import { summaryMarkdown } from '@/lib/meetings/summary/page'
import { organizationRoutes } from '@/lib/navigation/paths'
import { MeetingDocument } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-document'
import { SummaryMarkdown } from '@/app/o/[organizationId]/meetings/[meetingId]/summary-markdown'
import { hasSpeech, useMeetingTranscript, useRetryMeetingSummary } from '@/hooks/queries/meetings'

/** What the owner is told about why the summary failed, when it is theirs to have fixed. */
const SUMMARY_FAILURES: Record<NonNullable<Meeting['summaryFailure']>, string> = {
  out_of_usage: 'Your organization is out of Sim usage.',
  model_unavailable:
    "Sim couldn't reach the model that writes summaries. Ask an admin to check the AI model settings.",
}

interface SummaryOfMeetingProps {
  organizationId: string
  meeting: Meeting
}

/**
 * Writes the summary again for its owner, asking first when that would replace their edits. Render
 * `modal` once beside where `start` is offered.
 */
export function useSummarizeAgain(organizationId: string, meeting: Meeting) {
  const mutation = useRetryMeetingSummary(organizationId, meeting.id)
  const [confirming, setConfirming] = useState(false)
  const modal = (
    <ChipConfirmModal
      open={confirming}
      onOpenChange={setConfirming}
      title='Replace your edited summary'
      text='Regenerating replaces the edits you made to this summary'
      confirm={{
        label: 'Regenerate',
        pendingLabel: 'Regenerating…',
        onClick: () => mutation.mutateAsync(true),
      }}
    />
  )
  return {
    start: () =>
      meeting.summary?.edited
        ? setConfirming(true)
        : mutation.mutate(false, {
            onError: (error) =>
              toast.error("Couldn't regenerate summary", {
                description: getUserFacingErrorMessage(error, ''),
              }),
          }),
    isPending: mutation.isPending,
    modal,
  }
}

/** Tries a failed summary again. Edits the owner made stay; replacing them is Regenerate's. */
function RetrySummary({ organizationId, meeting }: SummaryOfMeetingProps) {
  const { mutate: retry, isPending } = useRetryMeetingSummary(organizationId, meeting.id)
  return (
    <Chip
      variant='border-shadow'
      disabled={isPending}
      onClick={() =>
        retry(false, {
          onError: (error) =>
            toast.error("Couldn't summarize meeting", {
              description: getUserFacingErrorMessage(error, ''),
            }),
        })
      }
    >
      {isPending ? 'Retrying…' : 'Try again'}
    </Chip>
  )
}

interface MissingSummaryProps extends SummaryOfMeetingProps {
  /** Absent while the transcript is already open. */
  onTranscriptOpen?: () => void
}

/**
 * Why a finished meeting has no summary: nobody spoke, or they said too little to summarize. The
 * microphone is blamed only in a meeting long enough to have had something to summarize.
 */
function NoSummary({ organizationId, meeting, onTranscriptOpen }: MissingSummaryProps) {
  const transcript = useMeetingTranscript(organizationId, meeting)
  const tooShort =
    meeting.endedAt !== null &&
    Date.parse(meeting.endedAt) - Date.parse(meeting.startedAt) < MEETING_MIN_SPEECH_MS
  if (transcript.isLoading) return <LoadingStatus>Loading transcript…</LoadingStatus>
  const spoken = hasSpeech(transcript)
  if (spoken || tooShort)
    return (
      <EmptyState
        inset='none'
        title='Too short to summarize'
        action={
          spoken &&
          onTranscriptOpen && (
            <Chip variant='border-shadow' onClick={onTranscriptOpen}>
              Open transcript
            </Chip>
          )
        }
      />
    )
  return transcript.isSuccess && !transcript.hasNextPage ? (
    <EmptyState
      inset='none'
      title='Nothing was transcribed'
      description='Sim may not have been allowed to use the microphone, or it was muted or the wrong one'
    />
  ) : (
    <EmptyState inset='none' title='No summary' />
  )
}

/** What to show in place of a summary that isn't there yet. */
function MissingSummary(props: MissingSummaryProps) {
  const { meeting } = props
  switch (meeting.status) {
    case 'recording':
    case 'paused':
      return (
        <EmptyState
          inset='none'
          title={meeting.status === 'recording' ? 'Recording' : 'Recording paused'}
          description='The summary is written when the recording stops'
        />
      )
    case 'processing':
      return <LoadingStatus>Writing the summary…</LoadingStatus>
    case 'failed':
      return (
        <EmptyState
          inset='none'
          title="The summary couldn't be written"
          description={
            meeting.summaryFailure ? SUMMARY_FAILURES[meeting.summaryFailure] : undefined
          }
          action={meeting.isOwner ? <RetrySummary {...props} /> : undefined}
        />
      )
    case 'ready':
      return <NoSummary {...props} />
  }
}

interface SummaryNoticeProps {
  children: string
  action?: ReactNode
}

/** A line above a summary that is about to be, or failed to be, replaced. */
function SummaryNotice({ children, action }: SummaryNoticeProps) {
  return (
    <div
      role='status'
      className='mb-4 flex min-h-7.5 items-center justify-between gap-2 text-caption text-[var(--text-muted)]'
    >
      {children}
      {action}
    </div>
  )
}

interface MeetingSummaryProps extends MissingSummaryProps {
  /** This Mac is recording the meeting again, which its status may not say yet. */
  isBeingRecorded: boolean
  onLineSelect: (line: number) => void
}

/**
 * A meeting's summary: its owner's to edit once it is ready, or once rewriting it failed, and
 * everyone else's to read.
 */
export function MeetingSummary({ isBeingRecorded, onLineSelect, ...props }: MeetingSummaryProps) {
  const { organizationId, meeting } = props
  if (!meeting.summary) return <MissingSummary {...props} />
  const failureNotice = meeting.status === 'failed' && (
    <SummaryNotice action={meeting.isOwner && <RetrySummary {...props} />}>
      {meeting.summaryFailure
        ? `The summary couldn't be updated. ${SUMMARY_FAILURES[meeting.summaryFailure]}`
        : "The summary couldn't be updated"}
    </SummaryNotice>
  )
  if (
    meeting.isOwner &&
    (meeting.status === 'ready' || meeting.status === 'failed') &&
    !isBeingRecorded
  )
    return (
      <>
        {failureNotice}
        <MeetingDocument {...props} part='summary' onLineSelect={onLineSelect} />
      </>
    )
  const page = summaryMarkdown(meeting.summary)
  if (meeting.status === 'ready' && !page) return <EmptyState inset='none' title='No summary' />
  return (
    <>
      {meeting.status === 'processing' && <SummaryNotice>Writing the summary…</SummaryNotice>}
      {failureNotice}
      <SummaryMarkdown meetingPath={organizationRoutes(organizationId).meeting(meeting.id)}>
        {page}
      </SummaryMarkdown>
    </>
  )
}
