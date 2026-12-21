import { toWellFormed, truncateAtCodePoint } from '@sim/utils/string'
import type { SpeakerTurn } from '@/main/meetings/client'
import type { CallView } from '@/main/meetings/speaker-apps'

/**
 * Looks further apart than this saw nothing in between, so what was open closed at the first;
 * three looks' worth by default at the quickest rate.
 */
const MAX_GAP_MS = 1_500
/** A turn still open this long is sent in parts, so that a crash loses no more than this. */
const PART_MS = 60_000
/** The longest name Sim keeps. */
const NAME_MAX_LENGTH = 100

type Kind = SpeakerTurn['kind']

/** A name as Sim takes it, or null for none: Sim drops NULs, and refuses an empty name. */
export function cleanName(name: string): string | null {
  const trimmed = name.replaceAll('\u0000', '').trim()
  const clean = toWellFormed(truncateAtCodePoint(trimmed, NAME_MAX_LENGTH, '')).trim()
  return clean || null
}

interface OpenTurn {
  kind: Kind
  name: string
  startMs: number
}

/**
 * Turns looks at a call, made over time, into who was shown speaking, or in a call of two, from
 * when until when in meeting time. A look that shows nothing ends whatever was open; one that comes
 * long after the last ends it at the last.
 */
export class SpeakerTurnLog {
  /** By kind and name. */
  private readonly open = new Map<string, OpenTurn>()
  private closed: SpeakerTurn[] = []
  private lastAtMs: number | null = null

  /** A look at `atMs`; `maxGapMs` is how long after the last one it still follows on from it. */
  observe(atMs: number, view: CallView | null, maxGapMs = MAX_GAP_MS): void {
    if (this.lastAtMs !== null && atMs < this.lastAtMs) return
    if (this.lastAtMs !== null && atMs - this.lastAtMs > maxGapMs) this.closeAll(this.lastAtMs)
    this.follow('speaking', view?.speaking ?? null, atMs)
    this.follow('roster', view?.pair ?? null, atMs)
    this.lastAtMs = atMs
  }

  /**
   * The turns over since the last take, and parts of any open for long. Once `final`, everything
   * still open ends at the last look.
   */
  take(final: boolean): SpeakerTurn[] {
    const at = this.lastAtMs
    if (at !== null) {
      for (const [key, turn] of this.open) {
        if (!final && at - turn.startMs < PART_MS) continue
        this.close(turn, at)
        if (final) this.open.delete(key)
        else turn.startMs = at
      }
    }
    const turns = this.closed
    this.closed = []
    return turns
  }

  private follow(kind: Kind, names: readonly string[] | null, at: number): void {
    const now = new Map<string, string>()
    for (const name of names ?? []) {
      const clean = cleanName(name)
      if (clean) now.set(`${kind}\u0000${clean}`, clean)
    }
    for (const [key, turn] of this.open) {
      if (turn.kind !== kind || now.has(key)) continue
      this.close(turn, at)
      this.open.delete(key)
    }
    for (const [key, name] of now) {
      if (!this.open.has(key)) this.open.set(key, { kind, name, startMs: at })
    }
  }

  private closeAll(at: number): void {
    for (const turn of this.open.values()) this.close(turn, at)
    this.open.clear()
  }

  /** Sim rounds and clamps the times to the meeting, and drops a turn that is left empty. */
  private close({ kind, name, startMs }: OpenTurn, endMs: number): void {
    if (endMs > startMs) this.closed.push({ kind, name, startMs, endMs })
  }
}
