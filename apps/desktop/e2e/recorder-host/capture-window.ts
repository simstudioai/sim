import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import type { SpeechSession } from '@sim/speech-protocol'
import type { MeetingCapture } from '@/main/meetings/recorder'
import type { CaptureEvent, NoSpeechSession } from '@/shared/meeting-capture'

interface CaptureWindowDeps {
  onEvent(event: CaptureEvent): void
  onCrash(): void
  openSpeechSession(track: DesktopMeetingTrack): Promise<SpeechSession | NoSpeechSession>
}

/** The way into the recorder for what the host is told was heard. */
export let page: CaptureWindowDeps
/** Whether the recorder is listening now. */
export let listening = false

export function createMeetingCapture(deps: CaptureWindowDeps): MeetingCapture {
  page = deps
  const stop = async () => {
    listening = false
  }
  return {
    start: () => {
      listening = true
    },
    pause: stop,
    halt: stop,
    abort: () => void stop(),
    async flush() {},
    retry() {},
    switchMicrophone() {},
    updateKeyterms() {},
  }
}
