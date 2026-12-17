'use client'

import type { ReactNode } from 'react'
import { MEETING_REFUSALS } from '@sim/desktop-bridge'
import { Chip, cn, toast } from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SummaryMarkdown } from '@/app/o/[organizationId]/meetings/[meetingId]/summary-markdown'
import { SummaryWritingGraphic } from '@/app/o/[organizationId]/meetings/[meetingId]/summary-writing-graphic'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
import { hasSpeech, useMeetingTranscript, useRetryMeetingSummary } from '@/hooks/queries/meetings'

interface MeetingSummaryProps {
  organizationId: string
  meeting: Meeting
}

function RetrySummary({ organizationId, meeting }: MeetingSummaryProps) {
  const { mutate: retry, isPending } = useRetryMeetingSummary(organizationId, meeting.id)
  return (
    <Chip
      variant='border'
      disabled={isPending}
      onClick={() => retry(undefined, { onError: (error) => toast.error(error.message) })}
    >
      {isPending ? 'Retrying...' : 'Retry'}
    </Chip>
  )
}

/** Why a finished meeting has no summary: nobody spoke, or they said too little to summarize. */
function NoSummary({ organizationId, meeting }: MeetingSummaryProps) {
  const transcript = useMeetingTranscript(organizationId, meeting)
  if (transcript.isLoading) return <LoadingStatus>Loading transcript…</LoadingStatus>
  if (hasSpeech(transcript)) return <EmptyState title='Too short to summarize' />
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
function MissingSummary(props: MeetingSummaryProps) {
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
          description={meeting.outOfUsage ? MEETING_REFUSALS.out_of_usage : undefined}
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

/** A meeting's summary and its owner's notes, for whoever is given them. */
export function MeetingSummary(props: MeetingSummaryProps) {
  const { organizationId, meeting } = props
  const { notes } = meeting
  if (!meeting.summary && !notes) return <MissingSummary {...props} />
  const { gist, body } = meeting.summary ?? { gist: '', body: '' }
  const meetingPath = organizationRoutes(organizationId).meeting(meeting.id)
  return (
    <>
      {meeting.status === 'processing' && <SummaryNotice>Writing the summary…</SummaryNotice>}
      {meeting.status === 'failed' && (
        <SummaryNotice action={meeting.isOwner && <RetrySummary {...props} />}>
          {meeting.outOfUsage
            ? `The summary couldn't be updated. ${MEETING_REFUSALS.out_of_usage}`
            : "The summary couldn't be updated"}
        </SummaryNotice>
      )}
      {gist && (
        <p className='break-words text-[var(--text-primary)] text-base leading-relaxed'>{gist}</p>
      )}
      {body && <SummaryMarkdown meetingPath={meetingPath}>{body}</SummaryMarkdown>}
      {notes && (
        <section className={cn(meeting.summary && 'mt-8')} aria-labelledby='meeting-notes'>
          <h2 id='meeting-notes' className='text-[var(--text-muted)] text-small'>
            Your notes
          </h2>
          <SummaryMarkdown meetingPath={meetingPath}>{notes}</SummaryMarkdown>
        </section>
      )}
    </>
  )
}
