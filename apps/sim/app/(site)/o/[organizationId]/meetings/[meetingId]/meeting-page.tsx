'use client'

import { useRef, useState } from 'react'
import {
  Button,
  ChipConfirmModal,
  ChipInput,
  ChipLink,
  ChipModalError,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  toast,
  useScrollEdges,
} from '@sim/emcn-legacy'
import { FileText, MessageSquareText, Mic, Pencil, Send, Trash } from '@sim/emcn-legacy/icons'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOrganization } from '@/lib/organizations/provider'
import { AskPanel } from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/ask-panel'
import MeetingLoading from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/loading'
import { MeetingSummary } from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/meeting-summary'
import { meetingParsers } from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/search-params'
import { ShareMeetingModal } from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/share-meeting-modal'
import { TranscriptPanel } from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/transcript-panel'
import { LoadError } from '@/app/(site)/o/[organizationId]/meetings/components/load-error'
import { MeetingsHeader } from '@/app/(site)/o/[organizationId]/meetings/components/meetings-header'
import { formatMeetingDate, formatMeetingLength } from '@/app/(site)/o/[organizationId]/meetings/format'
import { MeetingStatus } from '@/app/(site)/o/[organizationId]/meetings/meeting-status'
import { useResumeMeeting } from '@/app/(site)/o/[organizationId]/meetings/use-record-meeting'
import {
  hasSpeech,
  isRecording,
  isRefused,
  useDeleteMeeting,
  useMeeting,
  useMeetingTranscript,
  useRenameMeeting,
} from '@/hooks/queries/meetings'
import { useInlineRename } from '@/hooks/use-inline-rename'

/** "Dec 8 · 32 min", led by the owner's name on a meeting someone shared. */
function describeMeeting({ isOwner, owner, startedAt, endedAt, status }: Meeting): string {
  return [
    !isOwner && owner.name,
    formatMeetingDate(startedAt),
    !isRecording(status) && formatMeetingLength(startedAt, endedAt),
  ]
    .filter(Boolean)
    .join(' · ')
}

interface DeleteMeetingModalProps {
  organizationId: string
  meeting: Meeting
  onClose: () => void
}

function DeleteMeetingModal({ organizationId, meeting, onClose }: DeleteMeetingModalProps) {
  const router = useRouter()
  const remove = useDeleteMeeting(organizationId, meeting.id)
  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => !open && !remove.isPending && onClose()}
      title='Delete meeting'
      text={[
        { text: meeting.title, bold: true },
        ' will move to Recently deleted, and people you shared it with will lose access.',
      ]}
      confirm={{
        label: 'Delete',
        pendingLabel: 'Deleting...',
        pending: remove.isPending,
        onClick: () =>
          remove.mutate(undefined, {
            onSuccess: () => router.push(organizationRoutes(organizationId).meetings),
          }),
      }}
    >
      <ChipModalError>{remove.error?.message}</ChipModalError>
    </ChipConfirmModal>
  )
}

interface MeetingViewProps {
  organizationId: string
  meeting: Meeting
}

function MeetingView({ organizationId, meeting }: MeetingViewProps) {
  const [{ panel, line }, setPanel] = useQueryStates(meetingParsers)
  const contentRef = useRef<HTMLDivElement>(null)
  const contentEdges = useScrollEdges(contentRef)
  const [sharing, setSharing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const rename = useRenameMeeting(organizationId, meeting.id)
  const { editingId, editValue, isSaving, setEditValue, startRename, submitRename, cancelRename } =
    useInlineRename({
      onSave: (_id, title) =>
        rename.mutateAsync(title, { onError: (error) => toast.error(error.message) }),
    })

  const unsummarized = meeting.status === 'ready' && !meeting.summary
  const transcript = useMeetingTranscript(organizationId, meeting, unsummarized)
  // A meeting too short to summarize opens on its transcript instead.
  const opensByDefault = unsummarized && hasSpeech(transcript)
  const transcriptOpen =
    panel === 'transcript' || line !== null || (panel === null && opensByDefault)
  const { mothershipAvailable, searchAccess } = useOrganization()
  const canAsk = mothershipAvailable && searchAccess.memberScoped
  const askOpen = canAsk && panel === 'ask'
  // Once opened it stays, so putting it away loses neither a draft nor an answer.
  const [askOpened, setAskOpened] = useState(askOpen)
  if (askOpen && !askOpened) setAskOpened(true)
  const closed = opensByDefault ? 'closed' : null
  const showLine = (next: number) => void setPanel({ line: next })
  const closeTranscript = () => void setPanel({ panel: askOpen ? 'ask' : closed, line: null })
  const closeAsk = () => void setPanel({ panel: transcriptOpen ? 'transcript' : closed })
  const bothOpen = askOpen && transcriptOpen
  const resume = useResumeMeeting(meeting.id)
  const stopped = !isRecording(meeting.status)
  const description = describeMeeting(meeting)

  return (
    <div className='flex h-dvh flex-col bg-[var(--bg)]'>
      <MeetingsHeader
        aside={
          <span className='mr-2 flex min-w-0 items-center gap-2 max-md:hidden'>
            <MeetingStatus status={meeting.status} />
            <span className='whitespace-nowrap text-[var(--text-muted)] text-sm'>
              {description}
            </span>
          </span>
        }
        actions={[
          {
            id: 'transcript',
            text: 'Transcript',
            icon: FileText,
            active: transcriptOpen,
            onSelect: transcriptOpen
              ? closeTranscript
              : () => void setPanel({ panel: 'transcript', line: null }),
          },
          ...(canAsk
            ? [
                {
                  id: 'ask',
                  text: 'Ask',
                  icon: MessageSquareText,
                  active: askOpen,
                  // With the transcript open over Ask, pressing Ask returns to it rather than closing it.
                  onSelect:
                    askOpen && !transcriptOpen
                      ? closeAsk
                      : () => void setPanel({ panel: 'ask', line: null }),
                },
              ]
            : []),
          ...(resume
            ? [{ id: 'resume', text: 'Resume', icon: Mic, onSelect: () => void resume() }]
            : []),
          ...(meeting.isOwner && stopped
            ? [
                {
                  id: 'share',
                  text: 'Share',
                  icon: Send,
                  variant: 'primary' as const,
                  onSelect: () => setSharing(true),
                },
              ]
            : []),
        ]}
      >
        <Link
          href={organizationRoutes(organizationId).meetings}
          className='shrink-0 text-[var(--text-muted)] hover:text-[var(--text-body)]'
        >
          Meetings
        </Link>
        <span aria-hidden className='text-[var(--text-muted)]'>
          /
        </span>
        {editingId !== null ? (
          <ChipInput
            autoFocus
            aria-label='Meeting title'
            className='min-w-0 flex-1'
            value={editValue}
            disabled={isSaving}
            onChange={(event) => setEditValue(event.target.value)}
            onBlur={() => void submitRename()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submitRename()
              if (event.key === 'Escape') cancelRename()
            }}
          />
        ) : (
          <h1 className='min-w-0'>
            <OverflowText label={meeting.title} />
          </h1>
        )}
        {meeting.isOwner && editingId === null && (
          <>
            <Button
              variant='quiet'
              size='icon'
              aria-label='Rename'
              onClick={() => startRename(meeting.id, meeting.title)}
            >
              <Pencil className='size-[14px]' />
            </Button>
            {stopped && (
              <Button
                variant='quiet'
                size='icon'
                aria-label='Delete'
                onClick={() => setDeleting(true)}
              >
                <Trash className='size-[14px]' />
              </Button>
            )}
          </>
        )}
      </MeetingsHeader>
      <div className='@container flex min-h-0 flex-1'>
        <div
          ref={contentRef}
          className={cn(
            scrollFadeClass,
            'min-w-0 flex-1 overflow-y-auto',
            (transcriptOpen || askOpen) && '@max-3xl:hidden',
            bothOpen && '@4xl:@max-6xl:hidden'
          )}
          {...scrollFadeAttributes(contentEdges)}
        >
          <div className={'mx-auto flex min-h-full w-full max-w-chat flex-col px-6 py-6'}>
            <div className='mb-4 flex items-center gap-2 text-[var(--text-muted)] text-small md:hidden'>
              <MeetingStatus status={meeting.status} />
              {description}
            </div>
            <MeetingSummary organizationId={organizationId} meeting={meeting} />
          </div>
        </div>
        {transcriptOpen && (
          <TranscriptPanel
            organizationId={organizationId}
            meeting={meeting}
            line={line}
            onLineChange={showLine}
            onClose={closeTranscript}
          />
        )}
        {askOpened && (
          <AskPanel
            className={cn(
              !askOpen && 'hidden',
              bothOpen && '@max-4xl:hidden @4xl:@max-6xl:w-auto @4xl:@max-6xl:flex-1'
            )}
            organizationId={organizationId}
            meeting={meeting}
            onLineSelect={showLine}
            onClose={closeAsk}
          />
        )}
      </div>
      <ShareMeetingModal
        organizationId={organizationId}
        meeting={meeting}
        open={sharing}
        onClose={() => setSharing(false)}
      />
      {deleting && (
        <DeleteMeetingModal
          organizationId={organizationId}
          meeting={meeting}
          onClose={() => setDeleting(false)}
        />
      )}
    </div>
  )
}

interface MeetingPageProps {
  organizationId: string
  meetingId: string
}

export function MeetingPage({ organizationId, meetingId }: MeetingPageProps) {
  const query = useMeeting(organizationId, meetingId)
  const refused = isRefused(query.error)
  // A failed check keeps the page as it was; a refusal takes it away.
  if (query.data && !refused)
    return <MeetingView organizationId={organizationId} meeting={query.data} />
  if (!query.error) return <MeetingLoading />
  return (
    <div className='flex h-dvh flex-col bg-[var(--bg)]'>
      <MeetingsHeader>
        <h1 className='min-w-0 truncate'>Meetings</h1>
      </MeetingsHeader>
      {refused ? (
        <EmptyState
          title={
            query.data ? 'You no longer have access to this meeting' : 'This meeting is unavailable'
          }
          action={
            <ChipLink variant='border' href={organizationRoutes(organizationId).meetings}>
              Back to meetings
            </ChipLink>
          }
        />
      ) : (
        <LoadError message={query.error.message} onRetry={() => void query.refetch()} />
      )}
    </div>
  )
}
