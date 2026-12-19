'use client'

import { useEffect, useRef, useState } from 'react'
import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import {
  ChipConfirmModal,
  ChipLink,
  ChipSwitch,
  cn,
  scrollFadeAttributes,
  scrollFadeClass,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import {
  Calendar,
  FileText,
  MessageSquareText,
  Mic,
  Pencil,
  RefreshCw,
  Send,
  Trash,
} from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { getMeetingRecorder } from '@/lib/desktop/meetings'
import { MEETING_IMPORT_SOURCE_NAMES } from '@/lib/meetings/constants'
import { organizationRoutes } from '@/lib/navigation/paths'
import { PAGE_COLUMN_CLASS } from '@/app/o/[organizationId]/components/organization-page'
import { AskPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/ask-panel'
import { LinkEventModal } from '@/app/o/[organizationId]/meetings/[meetingId]/link-event-modal'
import MeetingLoading from '@/app/o/[organizationId]/meetings/[meetingId]/loading'
import { MeetingDocument } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-document'
import { MeetingEvent } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-event'
import { MeetingSummary } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-summary'
import {
  MEETING_TABS,
  meetingParsers,
} from '@/app/o/[organizationId]/meetings/[meetingId]/search-params'
import { ShareMeetingModal } from '@/app/o/[organizationId]/meetings/[meetingId]/share-meeting-modal'
import { TranscriptPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel'
import { DeleteMeetingModal } from '@/app/o/[organizationId]/meetings/delete-meeting-modal'
import { formatMeetingDate, formatMeetingLength } from '@/app/o/[organizationId]/meetings/format'
import { MeetingStatus } from '@/app/o/[organizationId]/meetings/meeting-status'
import { resumeAction } from '@/app/o/[organizationId]/meetings/use-record-meeting'
import { useRecording } from '@/app/o/[organizationId]/meetings/use-recording'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  hasSpeech,
  isRecording,
  isRefused,
  useMeeting,
  useMeetingTranscript,
  useRenameMeeting,
  useRetryMeetingSummary,
} from '@/hooks/queries/meetings'
import { useInlineRename } from '@/hooks/use-inline-rename'

/**
 * "Dec 8 · 32 min", led by the owner's name on a meeting someone shared, and ending with where an
 * imported one came from.
 */
function describeMeeting({
  isOwner,
  owner,
  startedAt,
  endedAt,
  status,
  importSource,
}: Meeting): string {
  return [
    !isOwner && owner.name,
    formatMeetingDate(startedAt),
    !isRecording(status) && formatMeetingLength(startedAt, endedAt),
    importSource && `Imported from ${MEETING_IMPORT_SOURCE_NAMES[importSource]}`,
  ]
    .filter(Boolean)
    .join(' · ')
}

interface MeetingViewProps {
  organizationId: string
  meeting: Meeting
  /** This Mac's recording, when it is of this meeting. */
  ownRecording: DesktopMeetingRecording | null
}

function MeetingView({ organizationId, meeting, ownRecording }: MeetingViewProps) {
  const router = useRouter()
  const [{ tab, panel, line }, setPanel] = useQueryStates(meetingParsers)
  const contentRef = useRef<HTMLDivElement>(null)
  const contentEdges = useScrollEdges(contentRef)
  const [sharing, setSharing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [linkingEvent, setLinkingEvent] = useState(false)
  const [replacingEdits, setReplacingEdits] = useState(false)
  const rename = useRenameMeeting(organizationId, meeting.id)
  const regenerate = useRetryMeetingSummary(organizationId, meeting.id)
  const { editingId, editValue, isSaving, setEditValue, startRename, submitRename, cancelRename } =
    useInlineRename({
      onSave: (_id, title) =>
        rename.mutateAsync(title, { onError: (error) => toast.error(error.message) }),
    })

  // Decided once, so that clearing the notes while writing them does not leave them.
  const [firstTab] = useState<'summary' | 'notes'>(() =>
    isRecording(meeting.status) || (meeting.status === 'ready' && !meeting.summary && meeting.notes)
      ? 'notes'
      : 'summary'
  )
  const shownTab = meeting.isOwner ? (tab ?? firstTab) : 'summary'
  const unsummarized = meeting.status === 'ready' && !meeting.summary
  const transcript = useMeetingTranscript(organizationId, meeting, unsummarized)
  // A meeting too short to summarize opens on its transcript instead.
  const opensByDefault = unsummarized && hasSpeech(transcript)
  const transcriptOpen =
    panel === 'transcript' || line !== null || (panel === null && opensByDefault)
  const { mothershipAvailable, searchAccess } = useOrganizationContext()
  const canAsk = mothershipAvailable && searchAccess.memberScoped
  // Calendars are among the accounts people connect for Search.
  const canLinkEvent = searchAccess.memberScoped && !meeting.importSource && !meeting.calendarEvent
  const askOpen = canAsk && panel === 'ask'
  // Once opened it stays, so putting it away loses neither a draft nor an answer.
  const [askOpened, setAskOpened] = useState(askOpen)
  if (askOpen && !askOpened) setAskOpened(true)
  const closed = opensByDefault ? 'closed' : null
  const showLine = (next: number) => void setPanel({ line: next })
  const closeTranscript = () => void setPanel({ panel: askOpen ? 'ask' : closed, line: null })
  const closeAsk = () => void setPanel({ panel: transcriptOpen ? 'transcript' : closed })
  const bothOpen = askOpen && transcriptOpen
  const resume = resumeAction(ownRecording)
  const recorder = getMeetingRecorder()
  const localPhase = ownRecording?.phase
  const isBeingRecorded = localPhase !== undefined && localPhase !== 'stopped'
  const stopped = !isRecording(meeting.status)
  // The server hears that a recording stopped only once this Mac has uploaded it.
  const status =
    !stopped && (localPhase === 'saving' || localPhase === 'stopped') ? 'saving' : meeting.status
  const description = describeMeeting(meeting)
  const canRegenerate =
    meeting.status === 'ready' &&
    meeting.summary !== null &&
    meeting.transcriptUnavailable === null &&
    !isBeingRecorded
  const regenerateSummary = (replaceEdits: boolean) =>
    regenerate.mutate(replaceEdits, {
      onSuccess: () => setReplacingEdits(false),
      onError: (error) => toast.error(error.message),
    })

  return (
    <Resource>
      <Resource.Header
        icon={Mic}
        breadcrumbs={[
          {
            label: 'Meetings',
            onClick: () => router.push(organizationRoutes(organizationId).meetings),
          },
          meeting.isOwner
            ? {
                label: meeting.title,
                editing: {
                  isEditing: editingId !== null,
                  value: editValue,
                  onChange: setEditValue,
                  onSubmit: submitRename,
                  onCancel: cancelRename,
                  disabled: isSaving,
                },
                dropdownItems: [
                  {
                    label: 'Rename',
                    icon: Pencil,
                    onClick: () => startRename(meeting.id, meeting.title),
                  },
                  ...(canLinkEvent
                    ? [
                        {
                          label: 'Link calendar event',
                          icon: Calendar,
                          onClick: () => setLinkingEvent(true),
                        },
                      ]
                    : []),
                  ...(canRegenerate
                    ? [
                        {
                          label: 'Regenerate summary',
                          icon: RefreshCw,
                          onClick: () =>
                            meeting.summary?.edited
                              ? setReplacingEdits(true)
                              : regenerateSummary(false),
                        },
                      ]
                    : []),
                  ...(stopped
                    ? [{ label: 'Delete', icon: Trash, onClick: () => setDeleting(true) }]
                    : []),
                ],
              }
            : { label: meeting.title },
        ]}
        aside={
          <span className='mr-2 flex min-w-0 items-center gap-2 max-md:hidden'>
            <MeetingStatus status={status} />
            <span className='whitespace-nowrap text-[var(--text-muted)] text-sm'>
              {description}
            </span>
          </span>
        }
        actions={[
          ...(recorder && isBeingRecorded
            ? [
                {
                  id: 'open-recording',
                  text: 'Open meeting',
                  icon: Mic,
                  onSelect: () => void recorder.openWindow(),
                },
              ]
            : []),
          ...(meeting.transcriptUnavailable
            ? []
            : [
                {
                  id: 'transcript',
                  text: 'Transcript',
                  icon: FileText,
                  active: transcriptOpen,
                  onSelect: transcriptOpen
                    ? closeTranscript
                    : () => void setPanel({ panel: 'transcript', line: null }),
                },
              ]),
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
      />
      <div className='@container flex min-h-0 flex-1'>
        <div
          className={cn(
            'flex min-w-0 flex-1 flex-col',
            (transcriptOpen || askOpen) && '@max-3xl:hidden',
            bothOpen && '@4xl:@max-6xl:hidden'
          )}
        >
          {meeting.isOwner && (
            <div className='flex shrink-0 px-4 py-2'>
              <ChipSwitch
                aria-label='Meeting view'
                value={shownTab}
                options={MEETING_TABS}
                onChange={(next) => void setPanel({ tab: next })}
              />
            </div>
          )}
          <div
            ref={contentRef}
            className={cn(scrollFadeClass, 'min-h-0 flex-1 overflow-y-auto')}
            {...scrollFadeAttributes(contentEdges)}
          >
            <div className={cn(PAGE_COLUMN_CLASS, 'flex min-h-full flex-col py-6')}>
              <div className='mb-4 flex items-center gap-2 text-[var(--text-muted)] text-small md:hidden'>
                <MeetingStatus status={status} />
                {description}
              </div>
              <MeetingEvent organizationId={organizationId} meeting={meeting} />
              {shownTab === 'notes' ? (
                <MeetingDocument
                  organizationId={organizationId}
                  meeting={meeting}
                  part='notes'
                  onLineSelect={showLine}
                />
              ) : (
                <MeetingSummary
                  organizationId={organizationId}
                  meeting={meeting}
                  isBeingRecorded={isBeingRecorded}
                  onLineSelect={showLine}
                  onTranscriptOpen={() => void setPanel({ panel: 'transcript', line: null })}
                />
              )}
            </div>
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
      {linkingEvent && (
        <LinkEventModal
          organizationId={organizationId}
          meetingId={meeting.id}
          onClose={() => setLinkingEvent(false)}
        />
      )}
      <ChipConfirmModal
        open={replacingEdits}
        onOpenChange={(open) => !open && !regenerate.isPending && setReplacingEdits(false)}
        title='Replace your edited summary?'
        text='Regenerating replaces the edits you made to this summary.'
        confirm={{
          label: 'Regenerate',
          pendingLabel: 'Regenerating...',
          pending: regenerate.isPending,
          onClick: () => regenerateSummary(true),
        }}
      />
      {deleting && (
        <DeleteMeetingModal
          organizationId={organizationId}
          meeting={meeting}
          onClose={() => setDeleting(false)}
          onDeleted={() => router.push(organizationRoutes(organizationId).meetings)}
        />
      )}
    </Resource>
  )
}

interface MeetingPageProps {
  organizationId: string
  meetingId: string
}

export function MeetingPage({ organizationId, meetingId }: MeetingPageProps) {
  const query = useMeeting(organizationId, meetingId)
  const recording = useRecording()
  const ownRecording = recording?.meetingId === meetingId ? recording : null
  const phase = ownRecording?.phase
  const lastPhase = useRef(phase)
  const { refetch } = query
  // Sim hears of a stop, a save or a resume only after this Mac does.
  useEffect(() => {
    const previous = lastPhase.current
    lastPhase.current = phase
    if (previous !== undefined && phase !== undefined && phase !== previous) void refetch()
  }, [phase, refetch])
  const refused = isRefused(query.error)
  // A failed check keeps the page as it was; a refusal takes it away.
  if (query.data && !refused)
    return (
      <MeetingView
        organizationId={organizationId}
        meeting={query.data}
        ownRecording={ownRecording}
      />
    )
  if (!query.error) return <MeetingLoading />
  return (
    <Resource>
      <Resource.Header icon={Mic} title='Meetings' />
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
        <ResourceLoadError message={query.error.message} onRetry={() => void query.refetch()} />
      )}
    </Resource>
  )
}
