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
 * ends when someone else, or nobody, is shown, or when the looks stop for a while.
 */
export class MeetTurns {
  private open: { name: string; startAt: number } | null = null
  private lastAt: number | null = null

  /** Who a look at `at` showed speaking, if anyone; returns the turns that this ended. */
  observe(at: number, name: string | null): MeetSpeakerTurn[] {
    const ended: MeetSpeakerTurn[] = []
    const close = (endAt: number) => {
      if (this.open && endAt - this.open.startAt >= MIN_TURN_MS)
        ended.push({ name: this.open.name, startAt: this.open.startAt, endAt })
      this.open = null
    }
    if (this.lastAt !== null && at - this.lastAt > MAX_GAP_MS) close(this.lastAt)
    if (this.open && (this.open.name !== name || at - this.open.startAt >= PART_MS)) close(at)
    if (!this.open && name !== null) this.open = { name, startAt: at }
    this.lastAt = at
    return ended
  }
}
