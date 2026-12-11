'use client'

import { useEffect, useState } from 'react'
import type { DesktopMeetingRecording, SimMeetingWindowApi } from '@sim/desktop-bridge'
import { Badge, Button, Chip, ChipLink, ChipSwitch, cn, OverflowText, toast } from '@sim/emcn'
import { Minus, PanelLeft } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { formatOffset } from '@/lib/meetings/offset'
import { organizationRoutes } from '@/lib/navigation/paths'
import MeetingWindowLoading from '@/app/(meeting-window)/o/[organizationId]/meetings/[meetingId]/live/loading'
import { Ask } from '@/app/o/[organizationId]/meetings/[meetingId]/ask-panel'
import { TranscriptPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel'
import { useLiveTranscript } from '@/app/o/[organizationId]/meetings/[meetingId]/use-live-transcript'
import { MeetingStatus } from '@/app/o/[organizationId]/meetings/meeting-status'
import {
  REFUSALS,
  type RecordingRemedy,
  recordingMessage,
} from '@/app/o/[organizationId]/meetings/recording'
import { useElapsed, useRecording } from '@/app/o/[organizationId]/meetings/use-recording'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { isRefused, useMeeting } from '@/hooks/queries/meetings'

const VIEWS = [
  { value: 'transcript', label: 'Transcript' },
  { value: 'ask', label: 'Ask' },
] as const

const NOTHING_SAID = {}

type View = (typeof VIEWS)[number]['value']

const PHASE = {
  recording: { variant: 'red', label: 'Recording' },
  paused: { variant: 'orange', label: 'Paused' },
} as const

interface RecordingControlsProps {
  recording: DesktopMeetingRecording
  bridge: SimMeetingWindowApi
  /** The meeting's page in Sim. */
  pageHref: string
}

/** How the recording is going, and what can be done about it. */
function RecordingControls({ recording, bridge, pageHref }: RecordingControlsProps) {
  const elapsed = useElapsed(recording)
  const { meetings } = bridge
  const { phase } = recording

  const resume = async () => {
    const result = await meetings.resume()
    const message = result.ok ? undefined : REFUSALS[result.reason]
    if (message) toast.error(message)
  }

  if (phase === 'recording' || phase === 'paused') {
    const { variant, label } = PHASE[phase]
    return (
      <div className='flex items-center gap-1'>
        <Badge variant={variant} dot className='mr-auto whitespace-nowrap tabular-nums'>
          {label} {formatOffset(elapsed)}
        </Badge>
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
      <Badge variant='gray' className='mr-auto whitespace-nowrap'>
        {phase === 'saving' ? 'Saving transcript' : 'Stopped'}
      </Badge>
      {recording.resumableUntil && <Chip onClick={() => void resume()}>Resume</Chip>}
      <ChipLink variant='primary' href={pageHref} target='_blank'>
        Open meeting
      </ChipLink>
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
  const { text, remedy } = message
  return (
    <div
      role='status'
      className='flex shrink-0 items-center gap-2 border-[var(--border)] border-b px-3 py-2 text-[var(--text-body)] text-small'
    >
      <p className='min-w-0 flex-1'>{text}</p>
      {remedy?.type === 'retry' && remedy.track === 'others' && (
        <Chip onClick={() => void meetings.openCallAudioSettings()}>Settings</Chip>
      )}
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
        <PanelLeft className='-scale-x-100 size-[14px]' />
      </Button>
      <Button variant='quiet' size='icon' aria-label='Hide' onClick={() => bridge.minimize()}>
        <Minus className='size-[14px]' />
      </Button>
    </>
  )
}

interface LiveMeetingProps {
  organizationId: string
  meeting: Meeting
  bridge: SimMeetingWindowApi
}

function LiveMeeting({ organizationId, meeting, bridge }: LiveMeetingProps) {
  const [view, setView] = useState<View>('transcript')
  const [askOpened, setAskOpened] = useState(false)
  const [line, setLine] = useState<number | null>(null)
  const heard = useLiveTranscript(meeting.id)
  const latest = useRecording()
  const recording = latest?.meetingId === meeting.id ? latest : null
  const { mothershipAvailable, searchAccess } = useOrganizationContext()
  const canAsk = mothershipAvailable && searchAccess.memberScoped

  const showView = (next: View) => {
    setView(next)
    if (next === 'ask') setAskOpened(true)
  }
  const showLine = (seq: number) => {
    setLine(seq)
    setView('transcript')
  }

  return (
    <div className='flex h-dvh flex-col bg-[var(--bg)]'>
      <header className='flex shrink-0 flex-col gap-2 border-[var(--border)] border-b p-3'>
        <div className='flex items-center gap-1'>
          <h1 className='min-w-0 flex-1 text-[var(--text-body)] text-sm'>
            <OverflowText label={meeting.title} />
          </h1>
          <WindowButtons bridge={bridge} />
        </div>
        {recording ? (
          <RecordingControls
            recording={recording}
            bridge={bridge}
            pageHref={organizationRoutes(organizationId).meeting(meeting.id)}
          />
        ) : (
          <div className='flex'>
            <MeetingStatus status={meeting.status} />
          </div>
        )}
      </header>
      {recording && <RecordingNotice recording={recording} meetings={bridge.meetings} />}
      {canAsk && (
        <div className='flex shrink-0 px-3 py-2'>
          <ChipSwitch aria-label='View' options={VIEWS} value={view} onChange={showView} />
        </div>
      )}
      <div className='@container flex min-h-0 flex-1'>
        {view === 'transcript' && (
          <TranscriptPanel
            organizationId={organizationId}
            meeting={meeting}
            line={line}
            onLineChange={setLine}
            heard={recording?.phase === 'recording' ? heard : { ...heard, partials: NOTHING_SAID }}
          />
        )}
        {/* Once opened it stays, so reading the transcript loses neither a draft nor an answer. */}
        {askOpened && (
          <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', view !== 'ask' && 'hidden')}>
            <Ask
              organizationId={organizationId}
              meeting={meeting}
              onLineSelect={showLine}
              onAnswer={() => bridge.answerArrived()}
            />
          </div>
        )}
      </div>
    </div>
  )
}

interface MeetingWindowProps {
  organizationId: string
  meetingId: string
}

/** Follows a meeting as it is recorded. Anywhere but in its own window, it is the meeting's page. */
export function MeetingWindow({ organizationId, meetingId }: MeetingWindowProps) {
  const router = useRouter()
  const [api, setApi] = useState<SimMeetingWindowApi>()
  const query = useMeeting(organizationId, meetingId)
  const pageHref = organizationRoutes(organizationId).meeting(meetingId)

  useEffect(() => {
    if (window.simMeetingWindow) setApi(window.simMeetingWindow)
    else router.replace(pageHref)
  }, [router, pageHref])

  if (!api || query.isPending) return <MeetingWindowLoading />
  if (query.data && !isRefused(query.error))
    return <LiveMeeting organizationId={organizationId} meeting={query.data} bridge={api} />
  return (
    <div className='flex h-dvh flex-col bg-[var(--bg)]'>
      {isRefused(query.error) ? (
        <EmptyState title='You no longer have access to this meeting' />
      ) : (
        <ResourceLoadError
          message={query.error?.message ?? 'Something went wrong'}
          onRetry={() => void query.refetch()}
        />
      )}
    </div>
  )
}
