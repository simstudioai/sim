import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CaptureEvent } from '@/shared/meeting-capture'
import { MeetingClock } from '@/shared/meeting-clock'

interface Source {
  open: boolean
  end(): void
}

/** The devices this Mac hears through: each request to open one waits to be answered. */
const devices = vi.hoisted(() => ({
  requests: [] as { grant(): void; refuse(): void }[],
  sources: [] as Source[],
}))
vi.mock('@/renderer/recorder/audio-source', () => ({
  openAudioSource: (_track: string, { onEnded }: { onEnded(): void }) =>
    new Promise((resolve, reject) => {
      devices.requests.push({
        grant: () => {
          const source: Source = {
            open: true,
            end: () => {
              source.open = false
              onEnded()
            },
          }
          devices.sources.push(source)
          resolve({
            close: () => {
              source.open = false
            },
          })
        },
        refuse: () => reject(new Error('NotFoundError')),
      })
    }),
}))

import { CaptureTrack } from '@/renderer/recorder/capture-track'
import { SpeechTrack } from '@/renderer/recorder/speech-track'

let events: CaptureEvent[]
let track: CaptureTrack
let handled: number
let retriesAt: number[]

const statuses = () => events.flatMap((e) => (e.type === 'track' ? [e.status] : []))
const openSources = () => devices.sources.filter(({ open }) => open)

async function answer(how: 'grant' | 'refuse'): Promise<void> {
  devices.requests.shift()?.[how]()
  await vi.advanceTimersByTimeAsync(0)
}

/** Does as the main process does: opens a lost track again when it is asked to. */
async function followRetries(ms: number, how: 'grant' | 'refuse'): Promise<void> {
  for (const until = performance.now() + ms; performance.now() < until; ) {
    for (const event of events.slice(handled)) {
      if (event.type === 'lost') retriesAt.push(performance.now() + event.retryInMs)
    }
    handled = events.length
    if (retriesAt.length > 0 && performance.now() >= retriesAt[0]) {
      retriesAt.shift()
      void track.open()
      await answer(how)
    }
    await vi.advanceTimersByTimeAsync(100)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  devices.requests = []
  devices.sources = []
  events = []
  handled = 0
  retriesAt = []
  track = new CaptureTrack(
    'me',
    new MeetingClock(),
    {
      openSpeechSession: async () => ({ retryAfterMs: null }),
      send: (event) => events.push(event),
    },
    null
  )
})

afterEach(() => {
  void track.release()?.finish()
  vi.useRealTimers()
})

it('keeps trying while a headset is swapped, and says how long it heard nothing', async () => {
  void track.open()
  await answer('grant')
  await vi.advanceTimersByTimeAsync(5_000)
  devices.sources[0].end()
  await followRetries(4_000, 'refuse')
  expect(statuses()).not.toContain('failed')
  await followRetries(6_000, 'grant')
  expect(statuses().at(-1)).toBe('live')
  const gap = events.find(({ type }) => type === 'line')
  expect(gap).toMatchObject({ line: { kind: 'gap', startMs: 5_000 } })
})

it('gives up after about fifteen seconds, trying less and less often', async () => {
  void track.open()
  await answer('grant')
  devices.sources[0].end()
  await followRetries(13_000, 'refuse')
  expect(statuses()).not.toContain('failed')
  await followRetries(4_000, 'refuse')
  expect(statuses().at(-1)).toBe('failed')
  expect(events.filter(({ type }) => type === 'lost').length).toBeLessThan(9)
})

it('gives up at once on sound that could not be had in the first place', async () => {
  void track.open()
  await answer('refuse')
  expect(statuses()).toEqual(['failed'])
})

it.each([
  ['while the first is being opened', false],
  ['once the first is open', true],
])('never opens two at once, when asked again %s', async (_when, granted) => {
  void track.open()
  if (granted) await answer('grant')
  void track.open()
  await answer('grant')
  await answer('grant')
  expect(openSources()).toHaveLength(1)
  track.release()
  expect(openSources()).toEqual([])
})

it('leaves nothing open that was granted after it was let go', async () => {
  void track.open()
  track.release()
  await answer('grant')
  expect(devices.sources).toHaveLength(1)
  expect(openSources()).toEqual([])
})

it.each(['a pause', 'a headset being swapped'])(
  'does not claim, after %s, to transcribe what it cannot',
  async (after) => {
    const api = {
      openSpeechSession: async () => ({ retryAfterMs: null }),
      send: (event: CaptureEvent) => void events.push(event),
    }
    const speech = new SpeechTrack({
      track: 'me',
      openSession: api.openSpeechSession,
      connect: () => {
        throw new Error('There is no session to connect to')
      },
      emit: api.send,
    })
    track = new CaptureTrack('me', new MeetingClock(), api, speech)
    void track.open()
    await answer('grant')
    speech.push(new Int16Array(4_000).fill(5_000), 0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(statuses().at(-1)).toBe('reconnecting')

    if (after === 'a pause') {
      track = new CaptureTrack('me', new MeetingClock(), api, track.release())
      void track.open()
      await answer('grant')
    } else {
      devices.sources[0].end()
      await followRetries(1_000, 'grant')
    }
    expect(statuses().at(-1)).toBe('reconnecting')
  }
)
