/**
 * Runs in Google Meet pages once the person turns on naming Meet speakers. While a call is open it
 * looks at who Meet shows speaking, and hands the extension each name with its start and end, and
 * nothing else of the page.
 */
import type { MeetSpeakerTurn } from '@sim/browser-extension-protocol'
import { MEET_SPEAKER_TURNS_MESSAGE } from '@/config'
import { isCallPath, readSpeaker } from '@/meet/reader'
import { MeetTurns } from '@/meet/turns'

/** About as often as anarlog's reader looks, and far less often than a call repaints. */
const LOOK_MS = 250

const turns = new MeetTurns()

function send(ended: MeetSpeakerTurn[]) {
  if (ended.length === 0) return
  try {
    void chrome.runtime
      .sendMessage({ type: MEET_SPEAKER_TURNS_MESSAGE, turns: ended })
      .catch(() => undefined)
  } catch {
    // The extension was updated or removed, which leaves this page's copy with no one to talk to.
    clearInterval(looking)
  }
}

const looking = setInterval(() => {
  send(turns.observe(Date.now(), isCallPath(location.pathname) ? readSpeaker(document) : null))
}, LOOK_MS)
addEventListener('pagehide', () => send(turns.observe(Date.now(), null)))
