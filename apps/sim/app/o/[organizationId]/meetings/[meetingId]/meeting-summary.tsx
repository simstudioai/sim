'use client'

import { type ReactNode, useState } from 'react'
import { Chip, ChipConfirmModal, toast } from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { MEETING_MIN_SPEECH_MS } from '@/lib/meetings/constants'
import { organizationRoutes } from '@/lib/navigation/paths'
import { MeetingDocument } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-document'
import { SummaryMarkdown } from '@/app/o/[organizationId]/meetings/[meetingId]/summary-markdown'
import { SummaryWritingGraphic } from '@/app/o/[organizationId]/meetings/[meetingId]/summary-writing-graphic'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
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
  const write = (replaceEdits: boolean) =>
    mutation.mutate(replaceEdits, {
      onSuccess: () => setConfirming(false),
      onError: (error) => toast.error(error.message),
    })
  const modal = (
    <ChipConfirmModal
      open={confirming}
      onOpenChange={(open) => !open && !mutation.isPending && setConfirming(false)}
      title='Replace your edited summary?'
      text='Regenerating replaces the edits you made to this summary.'
      confirm={{
        label: 'Regenerate',
        pendingLabel: 'Regenerating...',
        pending: mutation.isPending,
        onClick: () => write(true),
      }}
    />
  )
  return {
    start: () => (meeting.summary?.edited ? setConfirming(true) : write(false)),
    isPending: mutation.isPending,
    modal,
  }
}

/** Tries a failed summary again. Edits the owner made stay; replacing them is Regenerate's. */
function RetrySummary({ organizationId, meeting }: SummaryOfMeetingProps) {
  const { mutate: retry, isPending } = useRetryMeetingSummary(organizationId, meeting.id)
  return (
    <Chip
      variant='border'
      disabled={isPending}
      onClick={() => retry(false, { onError: (error) => toast.error(error.message) })}
    >
      {isPending ? 'Retrying...' : 'Retry'}
    </Chip>
  )
}

interface MissingSummaryProps extends SummaryOfMeetingProps {
  onTranscriptOpen: () => void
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
        title='Too short to summarize'
        action={
          spoken && (
            <Chip variant='border' onClick={onTranscriptOpen}>
              Open transcript
            </Chip>
          )
        }
      />
    )
  return transcript.isSuccess && !transcript.hasNextPage ? (
    <EmptyState
      title='Nothing was transcribed'
      description='Sim may not have been allowed to use the microphone, or it was muted or the wrong one.'
    />
  ) : (
    <EmptyState title='No summary' />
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
          title={meeting.status === 'recording' ? 'Recording' : 'Recording paused'}
          description='The summary is written when the recording stops.'
        />
      )
    case 'processing':
      return (
        <div
          role='status'
          className='flex flex-1 flex-col items-center justify-center gap-6 px-6 py-8'
        >
          <SummaryWritingGraphic />
          <p className='text-[var(--text-muted)] text-small'>Writing the summary…</p>
        </div>
      )
    case 'failed':
      return (
        <EmptyState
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
      className='mb-4 flex min-h-[30px] items-center justify-between gap-2 text-[var(--text-muted)] text-small'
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
  const { gist, body } = meeting.summary
  if (meeting.status === 'ready' && !gist && !body) return <EmptyState title='No summary' />
  return (
    <>
      {meeting.status === 'processing' && <SummaryNotice>Writing the summary…</SummaryNotice>}
      {failureNotice}
      {gist && (
        <p className='break-words text-[var(--text-primary)] text-base leading-relaxed'>{gist}</p>
      )}
      {body && (
        <SummaryMarkdown meetingPath={organizationRoutes(organizationId).meeting(meeting.id)}>
          {body}
        </SummaryMarkdown>
      )}
    </>
  )
}
