import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { beforeEach, expect, it } from 'vitest'
import { SilenceWatch } from '@/renderer/recorder/silence'
import { type CaptureEvent, MEETING_TRACKS } from '@/shared/meeting-capture'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const CHUNK_MS = 250

let sent: CaptureEvent[]
let watch: SilenceWatch
let nowMs: number

/**
 * Lets the meeting go on, each track's loudest sample at a steady level, out of 32,768; a track
 * left out hears nothing at all.
 */
function hear(levels: Partial<Record<DesktopMeetingTrack, number>>, ms: number): void {
  for (let left = ms; left > 0; left -= CHUNK_MS) {
    nowMs += CHUNK_MS
    for (const track of MEETING_TRACKS) {
      const level = levels[track]
      if (level !== undefined) watch.hear(track, level, nowMs)
    }
  }
}

const statuses = (track: DesktopMeetingTrack) =>
  sent.flatMap((event) => (event.type === 'track' && event.track === track ? [event.status] : []))

beforeEach(() => {
  sent = []
  nowMs = 5 * MINUTE
  watch = new SilenceWatch((event) => sent.push(event))
  watch.reset(nowMs)
  for (const track of MEETING_TRACKS) watch.report({ type: 'track', track, status: 'live' })
})

it('says a microphone giving only zeros is silent after 30 seconds, until it hears something', () => {
  hear({ me: 0, others: 5_000 }, 29 * SECOND)
  expect(statuses('me')).toEqual(['live'])
  hear({ me: 0, others: 5_000 }, 2 * SECOND)
  expect(statuses('me')).toEqual(['live', 'silent'])
  hear({ me: 20, others: 5_000 }, CHUNK_MS)
  expect(statuses('me')).toEqual(['live', 'silent', 'live'])
})

it('does not take a call nobody speaks in for one Sim cannot hear', () => {
  hear({ me: 5_000, others: 0 }, 10 * MINUTE)
  expect(statuses('others')).toEqual(['live'])
})

it('takes a quiet microphone for silence only once the call is quiet too', () => {
  hear({ me: 20, others: 5_000 }, 10 * MINUTE)
  expect(statuses('me')).toEqual(['live'])
  hear({ me: 20, others: 20 }, 2 * MINUTE - SECOND)
  expect(statuses('me')).toEqual(['live'])
  hear({ me: 20, others: 20 }, 2 * SECOND)
  expect([statuses('me'), statuses('others')]).toEqual([
    ['live', 'silent'],
    ['live', 'silent'],
  ])
})

it('leaves a track that is not live as it says', () => {
  hear({ me: 0, others: 5_000 }, MINUTE)
  watch.report({ type: 'track', track: 'me', status: 'reconnecting' })
  expect(statuses('me')).toEqual(['live', 'silent', 'reconnecting'])
})

it('counts zeros from the first chunk a microphone hears, not from when anything was heard', () => {
  hear({ me: 5_000, others: 5_000 }, SECOND)
  watch.report({ type: 'track', track: 'me', status: 'starting' })
  // Neither track hears anything for a while, though not long enough to count as a quiet meeting.
  nowMs += 90 * SECOND
  watch.report({ type: 'track', track: 'me', status: 'live' })
  hear({ me: 0 }, CHUNK_MS)
  expect(statuses('me')).toEqual(['live', 'starting', 'live'])
})

it('gives a microphone opened again a fresh 30 seconds, however long it was gone', () => {
  hear({ me: 5_000, others: 5_000 }, SECOND)
  watch.report({ type: 'track', track: 'me', status: 'starting' })
  hear({ others: 5_000 }, MINUTE)
  watch.report({ type: 'track', track: 'me', status: 'live' })
  hear({ me: 0, others: 5_000 }, 29 * SECOND)
  expect(statuses('me')).toEqual(['live', 'starting', 'live'])
  hear({ me: 0, others: 5_000 }, 2 * SECOND)
  expect(statuses('me').at(-1)).toBe('silent')
})
