import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import type { SpeakerTurn } from '@/main/meetings/client'
import {
  type CallTarget,
  callTargets,
  type CallView,
  parseAxNode,
  readCallView,
} from '@/main/meetings/speaker-apps'
import { SpeakerTurnLog } from '@/main/meetings/speaker-turns'

const logger = createLogger('MeetingSpeakers')

/** How often a call that shows who is speaking is looked at. */
const SPEAKING_EVERY_MS = 500
/** How often a call that shows only who is in it is looked at: that changes slowly. */
const ROSTER_EVERY_MS = 2_000
/** A look that took longer than this slows the next ones down, to spare the app. */
const SLOW_READ_MS = 150

/** `meeting-speakers.node`, which reads the call's window or tab. */
interface SpeakerReader {
  read(request: string): Promise<string>
}

function isReader(value: unknown): value is SpeakerReader {
  return isRecordLike(value) && typeof value.read === 'function'
}

/** The native reader, or null where it cannot run; recording works without it. */
export function loadSpeakerReader(): SpeakerReader | null {
  if (process.platform !== 'darwin') return null
  try {
    const reader: unknown = require(join(__dirname, 'native', 'meeting-speakers.node'))
    if (!isReader(reader)) throw new Error('Not the speaker reader')
    return reader
  } catch (error) {
    logger.warn('Meeting speakers will not be named from the meeting app', {
      error: getErrorMessage(error),
    })
    return null
  }
}

interface SpeakerWatchDeps {
  reader: SpeakerReader | null
  /** Whether the person has it on. */
  isEnabled(): boolean
  /** The apps in a call now, by the call watcher's names for them. */
  callApps(): readonly string[]
  /** The meeting being recorded and how far in it is, or null while nothing is being heard. */
  now(): { meetingId: string; ms: number } | null
}

/**
 * Looks at the call being recorded, while one is, to see who the meeting app shows speaking, and
 * keeps that as turns for the recorder to send. Reads only the call's own window or tab, one look
 * at a time, and keeps nothing but names and times.
 */
export class SpeakerWatch {
  private meetingId: string | null = null
  private log = new SpeakerTurnLog()
  private timer: NodeJS.Timeout | null = null
  private reading = false
  private disposed = false
  private looks = { total: 0, unseen: 0 }

  constructor(private readonly deps: SpeakerWatchDeps) {}

  /** Looks while a recording is being heard and the person has it on; call when either changes. */
  update(): void {
    const heard = this.disposed ? null : this.deps.now()
    if (!heard || !this.deps.reader || !this.deps.isEnabled()) {
      this.stopLooking()
      if (heard) this.log.observe(heard.ms, null)
      return
    }
    this.follow(heard.meetingId)
    if (!this.timer && !this.reading) this.schedule(0)
  }

  /** The turns a meeting has to send since the last take; `final` ends those still open. */
  take(meetingId: string, final: boolean): SpeakerTurn[] {
    if (this.meetingId !== meetingId) return []
    const turns = this.log.take(final)
    if (final) {
      logger.info('Looked at the meeting app during a recording', {
        meetingId,
        looks: this.looks.total,
        unseen: this.looks.unseen,
      })
      this.looks = { total: 0, unseen: 0 }
    }
    return turns
  }

  dispose(): void {
    this.disposed = true
    this.stopLooking()
    this.meetingId = null
    this.log = new SpeakerTurnLog()
  }

  /** A new meeting starts a new log: what was left of the last one went with its final take. */
  private follow(meetingId: string): void {
    if (this.meetingId === meetingId) return
    this.meetingId = meetingId
    this.log = new SpeakerTurnLog()
    this.looks = { total: 0, unseen: 0 }
  }

  private stopLooking(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      void this.look()
    }, delayMs)
  }

  private async look(): Promise<void> {
    const heard = this.disposed ? null : this.deps.now()
    const { reader } = this.deps
    if (!heard || !reader || !this.deps.isEnabled()) return this.update()
    this.follow(heard.meetingId)
    const target = callTargets(this.deps.callApps())[0]
    const startedAt = performance.now()
    this.reading = true
    let view: CallView | null = null
    try {
      view = target ? await readCall(reader, target) : null
    } finally {
      this.reading = false
    }
    const tookMs = performance.now() - startedAt
    // The recording may have stopped, or moved on to another meeting, during the look.
    const after = this.disposed ? null : this.deps.now()
    if (!after || after.meetingId !== heard.meetingId || !this.deps.isEnabled()) {
      return this.update()
    }
    this.looks.total++
    if (!view) this.looks.unseen++
    const every = target?.surface === 'zoom' ? SPEAKING_EVERY_MS : ROSTER_EVERY_MS
    // A slow look waits twice as long for the next, which still follows on from this one.
    this.log.observe(heard.ms, view, 3 * every + tookMs)
    if (!this.timer) {
      this.schedule(Math.max(0, (tookMs > SLOW_READ_MS ? 2 * every : every) - tookMs))
    }
  }
}

/** One look at the call, or null when it showed nothing that could be read. */
async function readCall(reader: SpeakerReader, target: CallTarget): Promise<CallView | null> {
  try {
    const answer: unknown = JSON.parse(
      await reader.read(
        JSON.stringify({
          bundleIds: target.bundleIds,
          surface: target.surface === 'zoom' ? 'zoom' : 'web',
          hosts: target.hosts,
        })
      )
    )
    if (!isRecordLike(answer) || answer.status !== 'ok') return null
    const root = parseAxNode(answer.root)
    if (!root) return null
    const view = readCallView(target.surface, root)
    // Cut short, a snapshot may have missed someone shown speaking, or someone in the call.
    return answer.complete === true ? view : null
  } catch (error) {
    logger.warn('Could not look at the meeting app', { error: getErrorMessage(error) })
    return null
  }
}
