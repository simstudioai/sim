/** The hidden page that hears a meeting. The main process drives it through `meetingCapture`. */
import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { CaptureTrack } from '@/renderer/recorder/capture-track'
import type { SpeechTrack } from '@/renderer/recorder/speech-track'
import {
  type CaptureCommand,
  type CapturePageApi,
  MEETING_TRACKS,
  PAUSE_LINGER_MS,
} from '@/shared/meeting-capture'
import { MeetingClock } from '@/shared/meeting-clock'

declare global {
  interface Window {
    simRecorder: CapturePageApi
    meetingCapture(command: CaptureCommand): Promise<void> | undefined
  }
}

const api = window.simRecorder
let tracks = new Map<DesktopMeetingTrack, CaptureTrack>()
/** What was transcribing the tracks of a meeting just paused, in case it goes straight on. */
const paused = new Map<DesktopMeetingTrack, { speech: SpeechTrack; timer: number }>()

function takePaused(name: DesktopMeetingTrack): SpeechTrack | null {
  const entry = paused.get(name)
  if (!entry) return null
  clearTimeout(entry.timer)
  paused.delete(name)
  return entry.speech
}

/** Stops hearing at once. What was heard last still goes out, and it is over once it has. */
async function release(pausing: boolean): Promise<void> {
  const released = [...tracks]
  tracks = new Map()
  await Promise.all(
    released.map(async ([name, track]) => {
      const speech = track.release()
      if (!speech) return
      if (!pausing) return speech.finish()
      const timer = window.setTimeout(() => void takePaused(name)?.finish(), PAUSE_LINGER_MS)
      paused.set(name, { speech, timer })
      await speech.flush()
    })
  )
  if (!pausing) await Promise.all(MEETING_TRACKS.map((name) => takePaused(name)?.finish()))
}

window.meetingCapture = (command): Promise<void> | undefined => {
  switch (command.type) {
    case 'start': {
      const clock = new MeetingClock(command.elapsedMs)
      for (const track of tracks.values()) void track.release()?.finish()
      tracks = new Map(
        MEETING_TRACKS.map((name) => [name, new CaptureTrack(name, clock, api, takePaused(name))])
      )
      for (const track of tracks.values()) void track.open()
      break
    }
    case 'retry':
      void tracks.get(command.track)?.open()
      break
    case 'flush':
      return Promise.all([...tracks.values()].map((track) => track.flush())).then(() => undefined)
    case 'halt':
      void release(command.pausing).then(() => api.send({ type: 'halted' }))
      break
  }
}
