/**
 * Runs in Google Meet pages once the person turns on naming Meet speakers. While a call is open it
 * looks at who Meet shows speaking, and hands the extension each name with its start and end, and
 * nothing else of the page. It stops for good when naming is turned off, or the extension updated.
 */
import { MEET_SPEAKER_TURNS_MESSAGE, MEET_SPEAKERS_STOP_MESSAGE } from '@/config'
import { isCallPath, readSpeaker } from '@/meet/reader'
import { MeetTurns } from '@/meet/turns'

/** About as often as anarlog's reader looks, and far less often than a call repaints. */
const LOOK_MS = 250

declare global {
  /** Whether a copy of this script is reading this page, as the extension may inject it again. */
  var simMeetSpeakersReading: boolean | undefined
}

function read() {
  const turns = new MeetTurns()
  let reading = true
  const stop = () => {
    if (!reading) return
    clearInterval(looking)
    reading = false
    globalThis.simMeetSpeakersReading = false
  }
  const look = (name: () => string | null) => {
    if (!reading) return
    // An updated or removed extension leaves this copy behind, with no one to hand names to.
    if (!chrome.runtime?.id) {
      stop()
      return
    }
    const ended = turns.observe(Date.now(), name())
    if (ended.length === 0) return
    void chrome.runtime.sendMessage({ type: MEET_SPEAKER_TURNS_MESSAGE, turns: ended }).then(
      (stillOn: unknown) => {
        if (stillOn === false) stop()
      },
      () => undefined
    )
  }
  const looking = setInterval(
    () => look(() => (isCallPath(location.pathname) ? readSpeaker(document) : null)),
    LOOK_MS
  )
  globalThis.simMeetSpeakersReading = true
  chrome.runtime.onMessage.addListener((message: unknown) => {
    if (message === MEET_SPEAKERS_STOP_MESSAGE) stop()
  })
  addEventListener('pagehide', () => look(() => null))
}

if (!globalThis.simMeetSpeakersReading) read()
