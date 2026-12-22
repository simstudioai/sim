import { sleep } from '@sim/utils/helpers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CaptureEvent } from '@/shared/meeting-capture'
import { MeetingClock } from '@/shared/meeting-clock'

interface Source {
  open: boolean
  end(): void
  hear(samples: Int16Array): void
  /** Sound it has taken in and not yet handed on, which it hands on as it closes. */
  holding: Int16Array | null
  failsToClose?: boolean
}

interface Device {
  deviceId: string
  groupId: string
}

/** This Mac's built-in microphone, its default until something else is plugged in. */
const BUILT_IN = { deviceId: 'built-in', groupId: 'built-in-group' }
const HEADSET = { deviceId: 'headset', groupId: 'headset-group' }
/** The inputs as the Mac lists them: its default first, under the id `default`. */
const inputs = (fallback: Device, ...others: Device[]) => [
  { deviceId: 'default', groupId: fallback.groupId },
  ...others,
]

/**
 * The devices this Mac hears through: each request to open one waits to be answered, and names
 * the microphone it asked for, null being the Mac's default.
 */
const devices = vi.hoisted(() => ({
  requests: [] as { microphone: string | null; grant(device?: Device): void; refuse(): void }[],
  sources: [] as Source[],
}))
vi.mock('@/renderer/recorder/audio-source', () => ({
  openAudioSource: (
    _track: string,
    { onEnded, onSound }: { onEnded(): void; onSound(samples: Int16Array): void },
    microphone: string | null
  ) =>
    new Promise((resolve, reject) => {
      devices.requests.push({
        microphone,
        grant: (device = { deviceId: 'default', groupId: 'built-in-group' }) => {
          const source: Source = {
            open: true,
            end: () => {
              source.open = false
              onEnded()
            },
            hear: onSound,
            holding: null,
          }
          devices.sources.push(source)
          resolve({
            device,
            close: async () => {
              // What the audio thread hands on comes in its own time.
              await sleep(20)
              if (source.failsToClose) throw new Error('InvalidStateError')
              if (source.holding) onSound(source.holding)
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

/** Lets go of the track, once its source has handed on what it held. */
async function release() {
  const released = track.release()
  await vi.advanceTimersByTimeAsync(50)
  return released
}

const statuses = () => events.flatMap((e) => (e.type === 'track' ? [e.status] : []))
const openSources = () => devices.sources.filter(({ open }) => open)

async function answer(how: 'grant' | 'refuse', device?: Device): Promise<void> {
  const request = devices.requests.shift()
  if (how === 'grant') request?.grant(device)
  else request?.refuse()
  await vi.advanceTimersByTimeAsync(0)
}

const asked = () => devices.requests.map(({ microphone }) => microphone)
const gaps = () => events.filter(({ type }) => type === 'line')

/** A track for the person, heard through the microphone chosen, open on the device given. */
async function hearMe(chosen: string | null, device?: Device): Promise<void> {
  track = new CaptureTrack(
    'me',
    new MeetingClock(),
    { openSpeechSession: async () => ({ retryAfterMs: null }), send: (e) => events.push(e) },
    null,
    chosen,
    () => null
  )
  void track.open()
  await answer('grant', device)
}

/** Does as the main process does: opens a lost track again when it is asked to. */
async function followRetries(ms: number, how: 'grant' | 'refuse'): Promise<void> {
  for (const until = performance.now() + ms; performance.now() < until;) {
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
    null,
    null,
    () => null
  )
})

afterEach(async () => {
  await (await release())?.finish()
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
  await release()
  expect(openSources()).toEqual([])
})

it('leaves nothing open that was granted after it was let go', async () => {
  void track.open()
  await release()
  await answer('grant')
  await vi.advanceTimersByTimeAsync(50)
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
      keyterms: () => null,
    })
    track = new CaptureTrack('me', new MeetingClock(), api, speech, null, () => null)
    void track.open()
    await answer('grant')
    speech.push(new Int16Array(4_000).fill(5_000), 0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(statuses().at(-1)).toBe('reconnecting')

    if (after === 'a pause') {
      track = new CaptureTrack('me', new MeetingClock(), api, await release(), null, () => null)
      void track.open()
      await answer('grant')
    } else {
      devices.sources[0].end()
      await followRetries(1_000, 'grant')
    }
    expect(statuses().at(-1)).toBe('reconnecting')
  }
)

it('hands on the last of the sound as it stops hearing', async () => {
  const speech = new SpeechTrack({
    track: 'me',
    openSession: async () => ({ retryAfterMs: null }),
    connect: () => {
      throw new Error('There is no session to connect to')
    },
    emit: (event) => void events.push(event),
    keyterms: () => null,
  })
  const api = {
    openSpeechSession: async () => ({ retryAfterMs: null }),
    send: (event: CaptureEvent) => void events.push(event),
  }
  track = new CaptureTrack('me', new MeetingClock(), api, speech, null, () => null)
  void track.open()
  await answer('grant')
  const [source] = devices.sources
  source.hear(new Int16Array(4_000).fill(5_000))
  source.holding = new Int16Array(2_000).fill(5_000)
  // As the page does, which ends what it was handed at once.
  const finished = Promise.resolve(track.release()).then((speech) => speech?.finish())
  await vi.advanceTimersByTimeAsync(50)
  await finished
  const gap = events.find((event) => event.type === 'line')
  expect(gap).toMatchObject({ line: { kind: 'gap' } })
  if (gap?.type !== 'line') return
  expect(gap.line.endMs - gap.line.startMs).toBe(375)
})

it("moves to the Mac's new default once, with no gap for so quick a swap", async () => {
  await hearMe(null)
  track.devicesChanged(inputs(HEADSET, BUILT_IN, HEADSET))
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([null])
  expect(openSources()).toEqual([])
  await answer('grant', { deviceId: 'default', groupId: HEADSET.groupId })
  track.devicesChanged(inputs(HEADSET, BUILT_IN, HEADSET))
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([])
  expect(openSources()).toHaveLength(1)
  expect(statuses().at(-1)).toBe('live')
  expect(gaps()).toEqual([])
})

it('stays on the default it hears while that is still the default', async () => {
  await hearMe(null)
  track.devicesChanged(inputs(BUILT_IN, BUILT_IN, HEADSET))
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([])
  expect(openSources()).toHaveLength(1)
})

it("hears the Mac's default while the chosen microphone is unplugged, and it again once back", async () => {
  track = new CaptureTrack(
    'me',
    new MeetingClock(),
    { openSpeechSession: async () => ({ retryAfterMs: null }), send: (e) => events.push(e) },
    null,
    HEADSET.deviceId,
    () => null
  )
  void track.open()
  expect(asked()).toEqual([HEADSET.deviceId])
  await answer('refuse')
  expect(asked()).toEqual([null])
  await answer('grant')
  expect(statuses()).toEqual(['live'])

  track.devicesChanged(inputs(BUILT_IN, BUILT_IN))
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([])
  track.devicesChanged(inputs(BUILT_IN, BUILT_IN, HEADSET))
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([HEADSET.deviceId])
  await answer('grant', HEADSET)
  track.devicesChanged(inputs(BUILT_IN, BUILT_IN, HEADSET))
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([])
})

it('switches at once to a microphone chosen while it is heard', async () => {
  await hearMe(null)
  track.switchMicrophone(HEADSET.deviceId)
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([HEADSET.deviceId])
  await answer('grant', HEADSET)
  expect(openSources()).toHaveLength(1)
  expect(gaps()).toEqual([])
})

it('switches, and lets go, though a source fails to close', async () => {
  await hearMe(null)
  devices.sources[0].failsToClose = true
  track.switchMicrophone(HEADSET.deviceId)
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([HEADSET.deviceId])
  await answer('grant', HEADSET)
  devices.sources[1].failsToClose = true
  await expect(release()).resolves.toBeInstanceOf(SpeechTrack)
})

it('keeps trying a switch that does not open at once, and tells of the gap it leaves', async () => {
  await hearMe(null)
  track.switchMicrophone(HEADSET.deviceId)
  await vi.advanceTimersByTimeAsync(50)
  await answer('refuse')
  await answer('refuse')
  await followRetries(1_500, 'refuse')
  await followRetries(3_000, 'grant')
  expect(statuses()).not.toContain('failed')
  expect(statuses().at(-1)).toBe('live')
  expect(gaps()).toHaveLength(1)
})

it('hears through a microphone chosen while it was being opened', async () => {
  void track.open()
  track.switchMicrophone(HEADSET.deviceId)
  await answer('grant')
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([HEADSET.deviceId])
})

it('hands on the last of the sound when it stops in the middle of a switch', async () => {
  const pushed: Int16Array[] = []
  const speech = {
    push: (samples: Int16Array) => void pushed.push(samples),
    report() {},
    finish: async () => {},
  } as unknown as SpeechTrack
  track = new CaptureTrack(
    'me',
    new MeetingClock(),
    { openSpeechSession: async () => ({ retryAfterMs: null }), send: (e) => events.push(e) },
    speech,
    null,
    () => null
  )
  void track.open()
  await answer('grant')
  devices.sources[0].holding = new Int16Array(2_000).fill(5_000)
  track.switchMicrophone(HEADSET.deviceId)
  let pushedByRelease = -1
  void track.release().then(() => {
    pushedByRelease = pushed.length
  })
  await vi.advanceTimersByTimeAsync(50)
  expect(pushedByRelease).toBe(1)
})

it('stays on a chosen microphone that is the default when System Default is chosen', async () => {
  track = new CaptureTrack(
    'me',
    new MeetingClock(),
    { openSpeechSession: async () => ({ retryAfterMs: null }), send: (e) => events.push(e) },
    null,
    HEADSET.deviceId,
    () => null
  )
  track.devicesChanged(inputs(HEADSET, BUILT_IN, HEADSET))
  void track.open()
  await answer('grant', HEADSET)
  track.switchMicrophone(null)
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([])
  expect(devices.sources).toHaveLength(1)
  expect(devices.sources[0].open).toBe(true)
})

it('keeps out the sound of a microphone that opened only after the track let go', async () => {
  const pushed: Int16Array[] = []
  const speech = {
    push: (samples: Int16Array) => void pushed.push(samples),
    report() {},
    finish: async () => {},
  } as unknown as SpeechTrack
  track = new CaptureTrack(
    'me',
    new MeetingClock(),
    { openSpeechSession: async () => ({ retryAfterMs: null }), send: (e) => events.push(e) },
    speech,
    null,
    () => null
  )
  void track.open()
  await track.release()
  devices.requests.shift()?.grant()
  devices.sources[0].holding = new Int16Array(2_000).fill(5_000)
  await vi.advanceTimersByTimeAsync(50)
  expect(devices.sources[0].open).toBe(false)
  expect(pushed).toHaveLength(0)
})

it('tries a listed microphone that would not open again only once it is back, or chosen again', async () => {
  track = new CaptureTrack(
    'me',
    new MeetingClock(),
    { openSpeechSession: async () => ({ retryAfterMs: null }), send: (e) => events.push(e) },
    null,
    HEADSET.deviceId,
    () => null
  )
  void track.open()
  await answer('refuse')
  await answer('grant')
  const listed = inputs(BUILT_IN, BUILT_IN, HEADSET)
  track.devicesChanged(listed)
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([])
  track.devicesChanged(inputs(BUILT_IN, BUILT_IN))
  track.devicesChanged(listed)
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([HEADSET.deviceId])
  await answer('refuse')
  await answer('grant')
  track.switchMicrophone(HEADSET.deviceId)
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([HEADSET.deviceId])
})

it('opens again with a microphone chosen once it had given up', async () => {
  void track.open()
  await answer('refuse')
  expect(statuses()).toEqual(['failed'])
  track.switchMicrophone(HEADSET.deviceId)
  expect(asked()).toEqual([HEADSET.deviceId])
  await answer('grant', HEADSET)
  expect(statuses().at(-1)).toBe('live')
})

it('takes no switch for lost sound, though the device it leaves ends meanwhile', async () => {
  await hearMe(null)
  track.switchMicrophone(HEADSET.deviceId)
  devices.sources[0].end()
  await vi.advanceTimersByTimeAsync(50)
  await answer('grant', HEADSET)
  expect(events.filter(({ type }) => type === 'lost')).toEqual([])
  expect(gaps()).toEqual([])
})

it("applies a change of the Mac's default that came while it was being opened", async () => {
  void track.open()
  track.devicesChanged(inputs(HEADSET, BUILT_IN, HEADSET))
  await answer('grant', { deviceId: 'default', groupId: BUILT_IN.groupId })
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([null])
  await answer('grant', { deviceId: 'default', groupId: HEADSET.groupId })
  expect(openSources()).toHaveLength(1)
})

it('ends on the default when System Default is picked while a chosen microphone fails to open', async () => {
  track.switchMicrophone(HEADSET.deviceId)
  expect(asked()).toEqual([HEADSET.deviceId])
  track.switchMicrophone(null)
  await answer('refuse')
  expect(asked()).toEqual([null])
  await answer('grant')
  expect(statuses()).toEqual(['live'])
  expect(events.filter(({ type }) => type === 'lost')).toEqual([])
})

it('tells of the gap a slow switch leaves', async () => {
  await hearMe(null)
  track.switchMicrophone(HEADSET.deviceId)
  await vi.advanceTimersByTimeAsync(1_500)
  await answer('refuse')
  await answer('grant')
  expect(gaps()).toHaveLength(1)
})

it('takes no notice of a microphone it has moved off ending later', async () => {
  await hearMe(null)
  track.switchMicrophone(HEADSET.deviceId)
  await vi.advanceTimersByTimeAsync(50)
  await answer('grant', HEADSET)
  track.switchMicrophone(null)
  await vi.advanceTimersByTimeAsync(50)
  await answer('grant')
  devices.sources[0].end()
  await vi.advanceTimersByTimeAsync(50)
  expect(events.filter(({ type }) => type === 'lost')).toEqual([])
  track.devicesChanged(inputs(BUILT_IN, BUILT_IN, HEADSET))
  await vi.advanceTimersByTimeAsync(50)
  expect(asked()).toEqual([])
})
