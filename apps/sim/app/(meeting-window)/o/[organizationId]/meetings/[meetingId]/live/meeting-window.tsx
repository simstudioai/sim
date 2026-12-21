'use client'

import { memo, type ReactNode, useEffect, useState } from 'react'
import {
  type DesktopMeetingMicrophones,
  type DesktopMeetingRecording,
  isLivePhase,
  type SimMeetingWindowApi,
} from '@sim/desktop-bridge'
import { Badge, Button, Chip, ChipDropdown, ChipLink, cn, OverflowText } from '@sim/emcn'
import { FileText, MessageSquareText, Mic, Minus, PanelLeft } from '@sim/emcn/icons'
import { formatElapsed } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { getMeetingWindow } from '@/lib/desktop/meetings'
import { organizationRoutes } from '@/lib/navigation/paths'
import MeetingWindowLoading from '@/app/(meeting-window)/o/[organizationId]/meetings/[meetingId]/live/loading'
import { Ask } from '@/app/o/[organizationId]/meetings/[meetingId]/ask-panel'
import { MeetingDocument } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-document'
import { TranscriptPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel'
import { useLiveTranscript } from '@/app/o/[organizationId]/meetings/[meetingId]/use-live-transcript'
import { MeetingStatus } from '@/app/o/[organizationId]/meetings/meeting-status'
import { recordingMessage, type RecordingRemedy } from '@/app/o/[organizationId]/meetings/recording'
import { explainRefusal } from '@/app/o/[organizationId]/meetings/use-record-meeting'
import { useElapsed, useRecording } from '@/app/o/[organizationId]/meetings/use-recording'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { isRefused, useMeeting } from '@/hooks/queries/meetings'

const NOTHING_SAID = {}

/** What shows over the notes, or beside them where there is room. */
type Panel = 'transcript' | 'ask'

const PHASE = {
  recording: { variant: 'red', label: 'Recording' },
  paused: { variant: 'orange', label: 'Paused' },
} as const

/** Stands for this Mac's default microphone among the device ids. */
const SYSTEM_DEFAULT = 'system-default'

interface MicrophoneChoiceProps {
  meetings: SimMeetingWindowApi['meetings']
}

/** Which microphone hears the person, where the app lets this window choose. */
function MicrophoneChoice({ meetings }: MicrophoneChoiceProps) {
  const [choice, setChoice] = useState<DesktopMeetingMicrophones>()

  useEffect(() => {
    const { getMicrophones, onMicrophones } = meetings
    if (!getMicrophones || !onMicrophones) return
    let told = false
    let disposed = false
    const unsubscribe = onMicrophones((next) => {
      told = true
      setChoice(next)
    })
    // What is sent meanwhile is newer than the answer.
    void getMicrophones().then((current) => {
      if (!told && !disposed) setChoice(current)
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [meetings])

  const { chooseMicrophone } = meetings
  if (!choice || !chooseMicrophone) return null
  const options = [
    { value: SYSTEM_DEFAULT, label: 'System default' },
    ...choice.microphones.map(({ deviceId, label }) => ({ value: deviceId, label })),
  ]
  const chosen = choice.chosen ?? SYSTEM_DEFAULT
  const name = options.find(({ value }) => value === chosen)?.label
  return (
    <ChipDropdown
      variant='ghost'
      iconOnly
      leftIcon={Mic}
      aria-label={`Microphone: ${name}`}
      value={chosen}
      options={options}
      align='end'
      matchTriggerWidth={false}
      onChange={(value) => void chooseMicrophone(value === SYSTEM_DEFAULT ? null : value)}
    />
  )
}

interface RecordingControlsProps {
  recording: DesktopMeetingRecording
  bridge: SimMeetingWindowApi
  /** The meeting's page in Sim. */
  pageHref: string
  /** Shown before the controls. */
  children?: ReactNode
}

/** How the recording is going, and what can be done about it. */
function RecordingControls({ recording, bridge, pageHref, children }: RecordingControlsProps) {
  const elapsed = useElapsed(recording)
  const { meetings, openMeeting } = bridge
  const { phase } = recording

  const resume = async () => {
    explainRefusal(await meetings.resume())
  }

  if (isLivePhase(phase)) {
    const { variant, label } = PHASE[phase]
    return (
      <div className='flex items-center gap-1'>
        <Badge variant={variant} dot className='mr-auto whitespace-nowrap tabular-nums'>
          {label} {formatElapsed(elapsed)}
        </Badge>
        {children}
        <MicrophoneChoice meetings={meetings} />
        {phase === 'recording' ? (
          <Chip onClick={() => void meetings.pause()}>Pause</Chip>
        ) : (
          <Chip onClick={() => void resume()}>Resume</Chip>
        )}
        <Chip variant='primary' onClick={() => void meetings.stop()}>
          Stop
        </Chip>
      </div>
    )
  }
  return (
    <div className='flex items-center gap-1'>
      <Badge variant='gray' className='mr-auto whitespace-nowrap tabular-nums'>
        {phase === 'saving' ? 'Saving transcript' : `Stopped ${formatElapsed(elapsed)}`}
      </Badge>
      {children}
      {recording.resumableUntil && <Chip onClick={() => void resume()}>Resume</Chip>}
      {openMeeting ? (
        <Chip variant='primary' onClick={() => openMeeting()}>
          Open meeting
        </Chip>
      ) : (
        <ChipLink variant='primary' href={pageHref} target='_blank'>
          Open meeting
        </ChipLink>
      )}
    </div>
  )
}

interface RecordingNoticeProps {
  recording: DesktopMeetingRecording
  meetings: SimMeetingWindowApi['meetings']
}

function RecordingNotice({ recording, meetings }: RecordingNoticeProps) {
  const message = recordingMessage(recording)
  if (!message) return null
  const apply = (remedy: RecordingRemedy) =>
    void (remedy.type === 'retry' ? meetings.retryTrack(remedy.track) : meetings.keepRecording())
  const { text, remedy, settings } = message
  const openSettings =
    settings === 'call-audio'
      ? meetings.openCallAudioSettings
      : settings === 'microphone'
        ? meetings.openMicrophoneSettings
        : undefined
  return (
    <div
      role='status'
      className='flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-2 text-small text-[var(--text-body)]'
    >
      <p className='min-w-0 flex-1'>{text}</p>
      {openSettings && <Chip onClick={() => void openSettings()}>Settings</Chip>}
      {remedy && (
        <Chip variant='border' onClick={() => apply(remedy)}>
          {remedy.type === 'retry' ? 'Retry' : 'Keep recording'}
        </Chip>
      )}
    </div>
  )
}

interface WindowButtonsProps {
  bridge: SimMeetingWindowApi
}

function WindowButtons({ bridge }: WindowButtonsProps) {
  const [docked, setDocked] = useState(false)
  useEffect(() => {
    void bridge.isDocked().then(setDocked)
  }, [bridge])
  return (
    <>
      <Button
        variant='quiet'
        size='icon'
        aria-label='Dock to the right edge'
        aria-pressed={docked}
        onClick={() => {
          bridge.setDocked(!docked)
          setDocked(!docked)
        }}
      >
        <PanelLeft className='size-[14px] -scale-x-100' />
      </Button>
      <Button variant='quiet' size='icon' aria-label='Hide' onClick={() => bridge.minimize()}>
        <Minus className='size-[14px]' />
      </Button>
    </>
  )
}

interface LiveTranscriptViewProps {
  organizationId: string
  meeting: Meeting
  /** Whether anything is being transcribed right now. */
  transcribing: boolean
  visible: boolean
  line: number | null
  onLineChange: (line: number) => void
}

/**
 * Goes on listening while it is out of sight. It holds what it hears itself because that changes
 * with every word said, which is no reason to draw the chat beside it again.
 */
function LiveTranscriptView({
  organizationId,
  meeting,
  transcribing,
  visible,
  line,
  onLineChange,
}: LiveTranscriptViewProps) {
  const heard = useLiveTranscript(meeting.id)
  if (!visible) return null
  return (
    <TranscriptPanel
      organizationId={organizationId}
      meeting={meeting}
      line={line}
      onLineChange={onLineChange}
      heard={transcribing ? heard : { ...heard, partials: NOTHING_SAID }}
    />
  )
}

interface LiveMeetingProps {
  organizationId: string
  meeting: Meeting
  bridge: SimMeetingWindowApi
  transcribing: boolean
  canAsk: boolean
  panel: Panel | null
  onPanelChange: (panel: Panel | null) => void
  line: number | null
  onLineChange: (line: number | null) => void
}

/** Memoized because a recording's state changes with every line, and little of it matters here. */
const LiveMeeting = memo(function LiveMeeting({
  organizationId,
  meeting,
  bridge,
  transcribing,
  canAsk,
  panel,
  onPanelChange,
  line,
  onLineChange,
}: LiveMeetingProps) {
  const [askOpened, setAskOpened] = useState(false)
  if (panel === 'ask' && !askOpened) setAskOpened(true)

  const togglePanel = (next: Panel) => {
    onPanelChange(panel === next ? null : next)
    onLineChange(null)
  }
  const showLine = (seq: number) => {
    onLineChange(seq)
    onPanelChange('transcript')
  }
  const beside = '@3xl:w-[400px] @3xl:flex-none @3xl:border-l border-[var(--border)]'

  return (
    <>
      {canAsk && (
        <div className='flex shrink-0 gap-1 px-3 py-2'>
          <Chip
            leftIcon={FileText}
            active={panel === 'transcript'}
            aria-pressed={panel === 'transcript'}
            onClick={() => togglePanel('transcript')}
          >
            Transcript
          </Chip>
          <Chip
            leftIcon={MessageSquareText}
            active={panel === 'ask'}
            aria-pressed={panel === 'ask'}
            onClick={() => togglePanel('ask')}
          >
            Ask
          </Chip>
        </div>
      )}
      <div className='@container flex min-h-0 flex-1'>
        <div
          className={cn(
            'flex min-w-0 flex-1 flex-col overflow-y-auto px-4 pb-4',
            panel && '@max-3xl:hidden'
          )}
        >
          <MeetingDocument
            organizationId={organizationId}
            meeting={meeting}
            part='notes'
            onLineSelect={showLine}
          />
        </div>
        <div
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col',
            beside,
            panel !== 'transcript' && 'hidden'
          )}
        >
          {/* A second transcription replaces lines heard live, so what was heard goes with them. */}
          <LiveTranscriptView
            key={meeting.transcriptRevision}
            organizationId={organizationId}
            meeting={meeting}
            transcribing={transcribing}
            visible={panel === 'transcript'}
            line={line}
            onLineChange={onLineChange}
          />
        </div>
        {/* Once opened it stays, so reading the transcript loses neither a draft nor an answer. */}
        {askOpened && (
          <div
            className={cn(
              'flex min-h-0 min-w-0 flex-1 flex-col',
              beside,
              (panel !== 'ask' || !canAsk) && 'hidden'
            )}
          >
            <Ask
              organizationId={organizationId}
              meeting={meeting}
              onLineSelect={showLine}
              onAnswer={() => bridge.answerArrived()}
            />
          </div>
        )}
      </div>
    </>
  )
})

interface MeetingWindowProps {
  organizationId: string
  meetingId: string
}

/** Follows a meeting as it is recorded. Anywhere but in its own window, it is the meeting's page. */
export function MeetingWindow({ organizationId, meetingId }: MeetingWindowProps) {
  const router = useRouter()
  const [bridge, setBridge] = useState<SimMeetingWindowApi>()
  const latest = useRecording()
  const recording = latest?.meetingId === meetingId ? latest : null
  const query = useMeeting(organizationId, meetingId)
  const refused = isRefused(query.error)
  const meeting = refused ? undefined : query.data
  const pageHref = organizationRoutes(organizationId).meeting(meetingId)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [line, setLine] = useState<number | null>(null)
  const { mothershipAvailable, searchAccess } = useOrganizationContext()
  const canAsk = mothershipAvailable && searchAccess.memberScoped
  const transcriptChip = meeting && !canAsk && meeting.transcriptUnavailable === null && (
    <Chip
      leftIcon={FileText}
      active={panel === 'transcript'}
      aria-pressed={panel === 'transcript'}
      onClick={() => {
        setPanel(panel === 'transcript' ? null : 'transcript')
        setLine(null)
      }}
    >
      Transcript
    </Chip>
  )

  useEffect(() => {
    const found = getMeetingWindow()
    if (found) setBridge(found)
    else router.replace(pageHref)
  }, [router, pageHref])

  if (!bridge) return <MeetingWindowLoading />
  // The recording is this Mac's, so it can be ended whatever Sim says about the meeting.
  return (
    <div className='flex h-dvh flex-col bg-[var(--bg)]'>
      <header className='flex shrink-0 flex-col gap-2 border-b border-[var(--border)] p-3'>
        <div className='flex items-center gap-1'>
          <h1 className='min-w-0 flex-1 text-sm text-[var(--text-body)]'>
            <OverflowText label={meeting?.title ?? recording?.title ?? 'Meeting'} />
          </h1>
          <WindowButtons bridge={bridge} />
        </div>
        {recording ? (
          <RecordingControls recording={recording} bridge={bridge} pageHref={pageHref}>
            {transcriptChip}
          </RecordingControls>
        ) : (
          meeting &&
          (meeting.status !== 'ready' || transcriptChip) && (
            <div className='flex items-center gap-1'>
              <div className='mr-auto flex'>
                <MeetingStatus status={meeting.status} />
              </div>
              {transcriptChip}
            </div>
          )
        )}
      </header>
      {recording && <RecordingNotice recording={recording} meetings={bridge.meetings} />}
      {meeting ? (
        <LiveMeeting
          organizationId={organizationId}
          meeting={meeting}
          bridge={bridge}
          transcribing={recording?.phase === 'recording'}
          canAsk={canAsk}
          panel={panel}
          onPanelChange={setPanel}
          line={line}
          onLineChange={setLine}
        />
      ) : refused ? (
        <EmptyState title='You no longer have access to this meeting' />
      ) : query.error ? (
        <ResourceLoadError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <LoadingStatus>Loading meeting…</LoadingStatus>
      )}
    </div>
  )
}
