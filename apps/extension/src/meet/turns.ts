import type { MeetSpeakerTurn } from '@sim/browser-extension-protocol'

/** Shorter than this is Meet's ring flickering, not someone speaking. */
const MIN_TURN_MS = 400
/**
 * Looks further apart than this saw nothing in between, so the turn ended at the first. Chrome
 * looks about once a second in a hidden tab, so this leaves room for its lateness.
 */
const MAX_GAP_MS = 3_000
/** A turn still open this long is sent in parts, so that it reaches Sim while the call goes on. */
const PART_MS = 60_000

/**
 * Turns looks at Meet, made over time, into who it showed speaking from when until when. A turn
 * runs from the first look that showed the name to the last, so one look alone is never a turn,
 * however far apart the looks are. It ends when someone else, or nobody, is shown, or when the
 * looks stop for a while.
 */
export class MeetTurns {
  private open: { name: string; startAt: number; lastAt: number } | null = null

  /** Who a look at `at` showed speaking, if anyone; returns the turns that this ended. */
  observe(at: number, name: string | null): MeetSpeakerTurn[] {
    const ended: MeetSpeakerTurn[] = []
    const open = this.open
    if (open && (open.name !== name || at - open.lastAt > MAX_GAP_MS)) {
      if (open.lastAt - open.startAt >= MIN_TURN_MS)
        ended.push({ name: open.name, startAt: open.startAt, endAt: open.lastAt })
      this.open = null
    }
    if (this.open) {
      this.open.lastAt = at
      if (at - this.open.startAt >= PART_MS) {
        ended.push({ name: this.open.name, startAt: this.open.startAt, endAt: at })
        this.open.startAt = at
      }
    } else if (name !== null) {
      this.open = { name, startAt: at, lastAt: at }
    }
    return ended
  }
}
