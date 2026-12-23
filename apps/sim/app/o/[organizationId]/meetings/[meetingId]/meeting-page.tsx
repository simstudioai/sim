'use client'

import { useEffect, useRef, useState } from 'react'
import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import {
  ChipLink,
  ChipTabs,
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
  Share,
  Trash,
} from '@sim/emcn/icons'
import { formatDay } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { getMeetingRecorder } from '@/lib/desktop/meetings'
import { MEETING_IMPORT_SOURCE_NAMES } from '@/lib/meetings/constants'
import { organizationRoutes } from '@/lib/navigation/paths'
import { AskPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/ask-panel'
import { LinkEventModal } from '@/app/o/[organizationId]/meetings/[meetingId]/link-event-modal'
import MeetingLoading from '@/app/o/[organizationId]/meetings/[meetingId]/loading'
import { MeetingDocument } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-document'
import { MeetingEvent } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-event'
import {
  MeetingSummary,
  useSummarizeAgain,
} from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-summary'
import {
  MEETING_TABS,
  meetingParsers,
} from '@/app/o/[organizationId]/meetings/[meetingId]/search-params'
import { TranscriptPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel'
import { DeleteMeetingModal } from '@/app/o/[organizationId]/meetings/delete-meeting-modal'
import { formatMeetingLength } from '@/app/o/[organizationId]/meetings/format'
import { MeetingStatus } from '@/app/o/[organizationId]/meetings/meeting-status'
import { ShareMeetingModal } from '@/app/o/[organizationId]/meetings/share-meeting-modal'
import { resumeAction } from '@/app/o/[organizationId]/meetings/use-record-meeting'
import { useRecording } from '@/app/o/[organizationId]/meetings/use-recording'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  hasSpeech,
  isRecording,
  isRefused,
  useMeeting,
  useMeetingTranscript,
  useRenameMeeting,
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
    formatDay(startedAt),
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
  const rename = useRenameMeeting(organizationId)
  const regenerate = useSummarizeAgain(organizationId, meeting)
  const { editingId, editValue, isSaving, setEditValue, startRename, submitRename, cancelRename } =
    useInlineRename({
      onSave: (_id, title) =>
        rename.mutateAsync(
          { meetingId: meeting.id, title },
          {
            onError: (error) =>
              toast.error("Couldn't rename meeting", {
                description: getUserFacingErrorMessage(error, ''),
              }),
          }
        ),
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
    (meeting.status === 'ready' || meeting.status === 'failed') &&
    meeting.summary !== null &&
    meeting.transcriptUnavailable === null &&
    meeting.importSource === null &&
    !isBeingRecorded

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
              }
            : { label: meeting.title },
        ]}
        trailActions={
          meeting.isOwner
            ? [
                {
                  label: 'Rename',
                  icon: Pencil,
                  onSelect: () => startRename(meeting.id, meeting.title),
                },
                ...(stopped
                  ? [{ label: 'Share', icon: Share, onSelect: () => setSharing(true) }]
                  : []),
                ...(canLinkEvent
                  ? [
                      {
                        label: 'Link calendar event',
                        icon: Calendar,
                        onSelect: () => setLinkingEvent(true),
                      },
                    ]
                  : []),
                ...(canRegenerate
                  ? [
                      {
                        label: 'Regenerate summary',
                        icon: RefreshCw,
                        onSelect: regenerate.start,
                        disabled: regenerate.isPending,
                      },
                    ]
                  : []),
                ...(stopped
                  ? [
                      {
                        id: 'delete',
                        label: 'Delete',
                        icon: Trash,
                        variant: 'destructive' as const,
                        onSelect: () => setDeleting(true),
                      },
                    ]
                  : []),
              ]
            : undefined
        }
        tabs={
          meeting.isOwner ? (
            <ChipTabs
              aria-label='Meeting view'
              value={shownTab}
              options={MEETING_TABS}
              onChange={(next) => void setPanel({ tab: next })}
            />
          ) : undefined
        }
        actions={[
          ...(recorder && isBeingRecorded
            ? [
                {
                  id: 'open-recording',
                  label: 'Open recording',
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
                  label: 'Transcript',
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
                  label: 'Ask',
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
            ? [{ id: 'resume', label: 'Resume', icon: Mic, onSelect: () => void resume() }]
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
          <div
            ref={contentRef}
            className={cn(scrollFadeClass, 'min-h-0 flex-1 overflow-y-auto')}
            {...scrollFadeAttributes(contentEdges)}
          >
            <div className='mx-auto flex min-h-full w-full max-w-chat flex-col p-6'>
              <div className='mb-4 flex flex-wrap items-center gap-2 text-sm text-[var(--text-muted)]'>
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
                  onTranscriptOpen={
                    transcriptOpen
                      ? undefined
                      : () => void setPanel({ panel: 'transcript', line: null })
                  }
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
      {regenerate.modal}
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
  const meeting = isBlockingQueryError(query) ? undefined : query.data
  const loadError = query.error && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(query.error, "Couldn't load this meeting")}
      onRetry={() => void query.refetch()}
      isRetrying={query.isFetching}
    />
  )
  // A failed check keeps the page as it was; a refusal takes it away.
  if (meeting)
    return (
      <>
        {loadError}
        <MeetingView
          organizationId={organizationId}
          meeting={meeting}
          ownRecording={ownRecording}
        />
      </>
    )
  if (!query.error) return <MeetingLoading />
  return (
    <Resource>
      <Resource.Header icon={Mic} title='Meetings' />
      {refused ? (
        <EmptyState
          inset='page'
          title={
            query.data ? 'You no longer have access to this meeting' : 'This meeting is unavailable'
          }
          action={
            <ChipLink variant='border-shadow' href={organizationRoutes(organizationId).meetings}>
              Back
            </ChipLink>
          }
        />
      ) : (
        loadError
      )}
    </Resource>
  )
}
