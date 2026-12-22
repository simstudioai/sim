'use client'

import { memo, useEffect, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { OverflowText } from '@sim/emcn/overflow-text'
import { FailureNotice, InlineNotice, StatusTag } from '@sim/emcn/status'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import { useRouter } from 'next/navigation'
import {
  explainRefusal,
  useCanAskAboutMeetings,
  useElapsed,
  useLiveTranscript,
  useMeetingRecord,
  useMeetingWindowBridge,
  useRecording,
  useWindowDock,
} from '@/app/(product)/_lib/data/meetings'
import {
  MEETING_STATUS,
  type Meeting,
  type MeetingRecording,
  type MeetingWindowBridge,
  meetingPaths,
  NOTHING_HEARD,
  recordingMessage,
  recordingPhase,
} from '@/app/(product)/_lib/data/meetings-model'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { MeetingAsk } from '@/app/(product)/o/[organizationId]/meetings/_components/meeting-ask/meeting-ask'
import styles from '@/app/(product)/o/[organizationId]/meetings/_components/meeting-window/meeting-window.module.css'
import { Transcript } from '@/app/(product)/o/[organizationId]/meetings/_components/transcript/transcript'

type View = 'transcript' | 'ask'

const VIEWS: readonly { value: View; label: string }[] = [
  { value: 'transcript', label: 'Transcript' },
  { value: 'ask', label: 'Ask' },
]

interface RecordingControlsProps {
  recording: MeetingRecording
  meetings: MeetingWindowBridge['meetings']
  /** Shows the meeting's page in Sim's main window; older desktop shells lack it. */
  openMeeting: MeetingWindowBridge['openMeeting']
  /** The meeting's page in Sim. */
  pageHref: string
}

/**
 * How the recording is going, and what can be done about it. Only its phase is announced: the time
 * beside it changes every second.
 */
function RecordingControls({ recording, meetings, openMeeting, pageHref }: RecordingControlsProps) {
  const elapsed = useElapsed(recording)
  const { phase } = recording
  const state = recordingPhase(recording)
  const resume = async () => explainRefusal(await meetings.resume())
  const status = (
    <>
      <StatusTag live intent={state.intent} label={state.label} />
      {state.elapsed && <span className={styles.elapsed}>{elapsed}</span>}
    </>
  )

  if (phase === 'recording' || phase === 'paused')
    return (
      <div className={styles.controls}>
        {status}
        <span className={styles.actions}>
          {phase === 'recording' ? (
            <Button iconLeft='pause' onClick={() => void meetings.pause()}>
              Pause
            </Button>
          ) : (
            <Button iconLeft='I083' onClick={() => void resume()}>
              Resume
            </Button>
          )}
          <Button iconLeft='I035' variant='primary' onClick={() => void meetings.stop()}>
            Stop
          </Button>
        </span>
      </div>
    )
  return (
    <div className={styles.controls}>
      {status}
      <span className={styles.actions}>
        {recording.resumableUntil && (
          <Button iconLeft='I083' onClick={() => void resume()}>
            Resume
          </Button>
        )}
        {openMeeting ? (
          <Button iconLeft='I030' variant='primary' onClick={() => openMeeting()}>
            Open meeting
          </Button>
        ) : (
          <Button iconLeft='I030' variant='primary' href={pageHref} target='_blank'>
            Open meeting
          </Button>
        )}
      </span>
    </div>
  )
}

interface RecordingNoticeProps {
  recording: MeetingRecording
  meetings: MeetingWindowBridge['meetings']
}

/** The one thing most worth telling about the recording, with what the person can do about it. */
function RecordingNotice({ recording, meetings }: RecordingNoticeProps) {
  const message = recordingMessage(recording)
  if (!message) return null
  const { text, remedy } = message
  return (
    <InlineNotice
      intent='warning'
      message={text}
      action={
        remedy && (
          <>
            {remedy.type === 'retry' && remedy.track === 'others' && (
              <Button size='sm' onClick={() => void meetings.openCallAudioSettings()}>
                Settings
              </Button>
            )}
            <Button
              size='sm'
              onClick={() =>
                void (remedy.type === 'retry'
                  ? meetings.retryTrack(remedy.track)
                  : meetings.keepRecording())
              }
            >
              {remedy.type === 'retry' ? 'Retry' : 'Keep recording'}
            </Button>
          </>
        )
      }
    />
  )
}

interface LiveTranscriptProps {
  organizationId: string
  meeting: Meeting
  /** Whether anything is being transcribed right now. */
  transcribing: boolean
  visible: boolean
  line: number | null
  onLineChange: (line: number) => void
}

/**
 * Goes on listening while it is out of sight. It holds what it hears itself, because that changes
 * with every word said, which is no reason to draw the chat beside it again.
 */
function LiveTranscript({
  organizationId,
  meeting,
  transcribing,
  visible,
  line,
  onLineChange,
}: LiveTranscriptProps) {
  const heard = useLiveTranscript(meeting.id)
  if (!visible) return null
  return (
    <Transcript
      organizationId={organizationId}
      meeting={meeting}
      line={line}
      onLineChange={onLineChange}
      heard={transcribing ? heard : { ...heard, partials: NOTHING_HEARD.partials }}
    />
  )
}

interface LiveMeetingProps {
  organizationId: string
  meeting: Meeting
  bridge: MeetingWindowBridge
  transcribing: boolean
}

/** Memoized because a recording's state changes with every line, and little of it matters here. */
const LiveMeeting = memo(function LiveMeeting({
  organizationId,
  meeting,
  bridge,
  transcribing,
}: LiveMeetingProps) {
  const canAsk = useCanAskAboutMeetings()
  const [view, setView] = useState<View>('transcript')
  const [askOpened, setAskOpened] = useState(false)
  const [line, setLine] = useState<number | null>(null)

  const showView = (next: View) => {
    setView(next)
    setLine(null)
    if (next === 'ask') setAskOpened(true)
  }

  return (
    <>
      {canAsk && (
        <div className={styles.views}>
          <ToggleGroup
            label='View'
            options={VIEWS}
            value={view}
            onSelect={showView}
            holdOnReselect
          />
        </div>
      )}
      <div className={styles.panel} data-hidden={view !== 'transcript' || undefined}>
        <LiveTranscript
          organizationId={organizationId}
          meeting={meeting}
          transcribing={transcribing}
          visible={view === 'transcript'}
          line={line}
          onLineChange={setLine}
        />
      </div>
      {/* Once opened it stays, so reading the transcript loses neither a draft nor an answer. */}
      {askOpened && (
        <div className={styles.panel} data-hidden={view !== 'ask' || undefined}>
          <MeetingAsk
            organizationId={organizationId}
            meeting={meeting}
            onLineSelect={(seq) => {
              setLine(seq)
              setView('transcript')
            }}
            onAnswer={() => bridge.answerArrived()}
            opensOutside
          />
        </div>
      )}
    </>
  )
})

interface WindowButtonsProps {
  bridge: MeetingWindowBridge
}

function WindowButtons({ bridge }: WindowButtonsProps) {
  const dock = useWindowDock(bridge)
  return (
    <span className={styles.actions}>
      <Button
        label={dock.docked ? 'Undock from the right edge' : 'Dock to the right edge'}
        iconLeft='I038'
        selected={dock.docked}
        onClick={dock.toggle}
      />
      <Button label='Hide' iconLeft='I105' onClick={() => bridge.minimize()} />
    </span>
  )
}

interface MeetingWindowProps {
  organizationId: string
  meetingId: string
}

/**
 * Follows a meeting as this Mac records it, in the floating window Sim Desktop opens beside the
 * call: the recording's controls, what it has to say, and the transcript and Ask. The recording is
 * this Mac's, so it can be ended whatever Sim says about the meeting. Anywhere but that window, it
 * is the meeting's page.
 */
export function MeetingWindow({ organizationId, meetingId }: MeetingWindowProps) {
  const router = useRouter()
  const bridge = useMeetingWindowBridge()
  const latest = useRecording()
  const recording = latest?.meetingId === meetingId ? latest : null
  const record = useMeetingRecord(organizationId, meetingId)
  const { meeting } = record
  const pageHref = meetingPaths(useSurfaceScope(), meetingId).meeting

  useEffect(() => {
    if (bridge === null) router.replace(pageHref)
  }, [bridge, router, pageHref])

  if (!bridge) return null
  const title = meeting?.title ?? recording?.title ?? 'Meeting'
  return (
    <main className={styles.window}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <h1 className={styles.title}>
            <OverflowText text={title}>{title}</OverflowText>
          </h1>
          <WindowButtons bridge={bridge} />
        </div>
        {recording ? (
          <RecordingControls
            recording={recording}
            meetings={bridge.meetings}
            openMeeting={bridge.openMeeting}
            pageHref={pageHref}
          />
        ) : (
          meeting && (
            <StatusTag
              live
              label={MEETING_STATUS[meeting.status].label}
              intent={MEETING_STATUS[meeting.status].intent}
            />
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
        />
      ) : record.refused ? (
        <EmptyState title='You no longer have access to this meeting' />
      ) : (
        record.error && (
          <FailureNotice
            message='The meeting could not be loaded.'
            retrying={record.retrying}
            onRetry={record.retry}
          />
        )
      )}
    </main>
  )
}
