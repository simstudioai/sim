'use client'

import { useEffect, useRef, useState } from 'react'
import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import {
  Chip,
  ChipTabs,
  cn,
  RowActionsMenu,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { Calendar, FileText, MessageSquareText, Mic, RefreshCw } from '@sim/emcn/icons'
import { formatDay } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { DetailsHeader } from '@/components/details-header/details-header'
import { EmptyState } from '@/components/empty-state/empty-state'
import { QueryLoadError } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import { isApiClientError, readableData } from '@/lib/api/client/errors'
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
import {
  meetingsParsers,
  serializeMeetingsView,
} from '@/app/o/[organizationId]/meetings/search-params'
import { ShareMeetingModal } from '@/app/o/[organizationId]/meetings/share-meeting-modal'
import { resumeAction } from '@/app/o/[organizationId]/meetings/use-record-meeting'
import { useRecording } from '@/app/o/[organizationId]/meetings/use-recording'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { InlineRenameInput } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  deleteAction,
  renameAction,
  shareAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'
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

/** The meetings list this meeting was opened from, with its view and search. */
function useMeetingsHref(organizationId: string): string {
  const [list] = useQueryStates(meetingsParsers)
  return serializeMeetingsView(organizationRoutes(organizationId).meetings, list)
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
  const renameOnClose = useRef(false)
  const rename = useRenameMeeting(organizationId)
  const regenerate = useSummarizeAgain(organizationId, meeting)
  const { editingId, editValue, isSaving, setEditValue, startRename, submitRename, cancelRename } =
    useInlineRename({
      onSave: (_id, title) =>
        rename.mutateAsync(
          { meetingId: meeting.id, title },
          {
            onError: (error) => toastError("Couldn't rename meeting", error),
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

  const meetingsHref = useMeetingsHref(organizationId)
  const toggleTranscript = transcriptOpen
    ? closeTranscript
    : () => void setPanel({ panel: 'transcript', line: null })
  // With the transcript open over Ask, pressing Ask returns to it rather than closing it.
  const toggleAsk =
    askOpen && !transcriptOpen ? closeAsk : () => void setPanel({ panel: 'ask', line: null })
  const hasViews = !meeting.transcriptUnavailable || canAsk
  // The Transcript and Ask toggles end the tabs line; with no tabs, they end the subject row.
  const panelToggles = hasViews ? (
    <div className='flex shrink-0 items-center gap-1'>
      {!meeting.transcriptUnavailable && (
        <Chip
          leftIcon={FileText}
          active={transcriptOpen}
          aria-pressed={transcriptOpen}
          onClick={toggleTranscript}
        >
          Transcript
        </Chip>
      )}
      {canAsk && (
        <Chip
          leftIcon={MessageSquareText}
          active={askOpen}
          aria-pressed={askOpen}
          onClick={toggleAsk}
        >
          Ask
        </Chip>
      )}
    </div>
  ) : undefined

  return (
    <Resource>
      <DetailsHeader
        backHref={meetingsHref}
        subject={{
          title: meeting.title,
          titleContent:
            editingId !== null ? (
              <InlineRenameInput
                value={editValue}
                onChange={setEditValue}
                onSubmit={submitRename}
                onCancel={cancelRename}
                disabled={isSaving}
              />
            ) : undefined,
          leading: <Mic />,
          detail: (
            <span className='flex flex-wrap items-center gap-x-2'>
              <MeetingStatus status={status} />
              {description}
            </span>
          ),
          controls: meeting.isOwner ? (
            <RowActionsMenu
              label='Meeting actions'
              // Rename starts once the menu has handed focus back, so the field keeps it.
              onCloseAutoFocus={(event) => {
                if (!renameOnClose.current) return
                renameOnClose.current = false
                event.preventDefault()
                startRename(meeting.id, meeting.title)
              }}
              actions={() => [
                renameAction(() => {
                  renameOnClose.current = true
                }),
                canLinkEvent && {
                  label: 'Link calendar event',
                  icon: Calendar,
                  onSelect: () => setLinkingEvent(true),
                },
                canRegenerate && {
                  label: 'Regenerate summary',
                  icon: RefreshCw,
                  onSelect: regenerate.start,
                  disabled: regenerate.isPending,
                },
                stopped && deleteAction(() => setDeleting(true)),
              ]}
            />
          ) : (
            panelToggles
          ),
          actions: [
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
            ...(resume
              ? [{ id: 'resume', label: 'Resume', icon: Mic, onSelect: () => void resume() }]
              : []),
            ...(meeting.isOwner && stopped ? [shareAction(() => setSharing(true))] : []),
          ],
        }}
        tabs={
          meeting.isOwner && (
            <>
              <ChipTabs
                aria-label='Meeting view'
                value={shownTab}
                options={MEETING_TABS}
                onChange={(next) => void setPanel({ tab: next })}
              />
              {/* The panels open on the right, so their toggles end the line. */}
              <div className='ml-auto md:-mr-2'>{panelToggles}</div>
            </>
          )
        }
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
            {/* The body starts on the subject's edge, as a details page's does, at a reading measure. */}
            <div className='flex min-h-full w-full max-w-chat flex-col px-4 pt-4 pb-page-block md:px-page-inline'>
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
                  onTranscriptOpen={transcriptOpen ? undefined : toggleTranscript}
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
          onDeleted={() => router.push(meetingsHref)}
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
  const meetingsHref = useMeetingsHref(organizationId)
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
  const meeting = readableData(query)
  const loadError = query.error && (
    <QueryLoadError query={query} fallback="Couldn't load this meeting" />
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
      <DetailsHeader backHref={meetingsHref} />
      {refused ? (
        <EmptyState
          inset='page'
          title={
            isApiClientError(query.error) && query.error.status === 404
              ? 'Meeting not found'
              : 'This meeting is unavailable'
          }
        />
      ) : (
        loadError
      )}
    </Resource>
  )
}
