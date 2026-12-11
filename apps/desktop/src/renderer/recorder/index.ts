/** The hidden page that hears a meeting. The main process drives it through `meetingCapture`. */
import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { CaptureTrack } from '@/renderer/recorder/capture-track'
import { type CaptureCommand, type CapturePageApi, MEETING_TRACKS } from '@/shared/meeting-capture'
import { MeetingClock } from '@/shared/meeting-clock'

declare global {
  interface Window {
    simRecorder: CapturePageApi
    meetingCapture(command: CaptureCommand): Promise<void> | undefined
  }
}

const api = window.simRecorder
let clock = new MeetingClock()
let tracks = new Map<DesktopMeetingTrack, CaptureTrack>()

/** Stops hearing without waiting for it; what is heard last still goes out. */
function release(): Promise<unknown> {
  const released = [...tracks.values()]
  tracks = new Map()
  return Promise.all(released.map((track) => track.finish()))
}

window.meetingCapture = (command): Promise<void> | undefined => {
  switch (command.type) {
    case 'start':
      void release()
      clock = new MeetingClock(command.elapsedMs)
      for (const name of MEETING_TRACKS) {
        const track = new CaptureTrack(name, clock, api)
        tracks.set(name, track)
        void track.open()
      }
      break
    case 'sync':
      clock.sync(command.elapsedMs)
      for (const track of tracks.values()) track.resync()
      break
    case 'retry':
      void tracks.get(command.track)?.open()
      break
    case 'flush':
      return Promise.all([...tracks.values()].map((track) => track.flush())).then(() => undefined)
    case 'halt':
      void release().then(() => api.send({ type: 'halted' }))
      break
  }
}
