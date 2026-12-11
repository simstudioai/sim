import { beforeEach, expect, it, vi } from 'vitest'
import type { CaptureCommand, CaptureEvent } from '@/shared/meeting-capture'

interface FakeSpeech {
  of: string
  flush(): Promise<void>
  finish(): Promise<void>
}

/** Each track's sound, which takes as long as a test says to hand on its last. */
const tracks = vi.hoisted(() => ({
  releases: [] as (() => void)[],
  finished: [] as string[],
  /** Each track opened, with what was transcribing it before, if anything. */
  opened: [] as { name: string; speech: unknown }[],
}))
vi.mock('@/renderer/recorder/capture-track', () => ({
  CaptureTrack: class {
    private readonly speech: FakeSpeech
    constructor(
      private readonly name: string,
      _clock: unknown,
      _api: unknown,
      earlier: FakeSpeech | null
    ) {
      tracks.opened.push({ name, speech: earlier })
      this.speech = earlier ?? {
        of: `${name} ${tracks.opened.length}`,
        flush: async () => {},
        finish: async () => void tracks.finished.push(this.speech.of),
      }
    }
    open() {}
    release() {
      return new Promise((resolve) => tracks.releases.push(() => resolve(this.speech)))
    }
  },
}))

const sent: CaptureEvent[] = []
let capture: (command: CaptureCommand) => unknown

const halted = () => sent.map((event) => event.type === 'halted' && event.id)
async function handOn(): Promise<void> {
  for (const release of tracks.releases.splice(0)) release()
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  sent.length = 0
  tracks.releases = []
  tracks.finished = []
  tracks.opened = []
  const page: Record<string, unknown> = {
    simRecorder: { send: (event: CaptureEvent) => sent.push(event), openSpeechSession: vi.fn() },
    setTimeout,
    clearTimeout,
  }
  vi.stubGlobal('window', page)
  await import('@/renderer/recorder/index')
  capture = page.meetingCapture as typeof capture
  capture({ type: 'start', elapsedMs: 0 })
})

it('says it has stopped only once what a pause still held is over too', async () => {
  capture({ type: 'halt', id: 1, pausing: true })
  capture({ type: 'halt', id: 2, pausing: false })
  await vi.advanceTimersByTimeAsync(0)
  expect(halted()).toEqual([])
  await handOn()
  expect(tracks.finished.sort()).toEqual(['me 1', 'others 2'])
  expect(halted()).toEqual([1, 2])
})

it('goes on with the sessions of a pause it is resumed from at once', async () => {
  capture({ type: 'halt', id: 1, pausing: true })
  capture({ type: 'start', elapsedMs: 1_000 })
  await handOn()
  expect(tracks.opened.slice(2).map(({ speech }) => (speech as FakeSpeech | null)?.of)).toEqual([
    'me 1',
    'others 2',
  ])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(tracks.finished).toEqual([])
})

it('hears nothing more once stopped, though it was being resumed', async () => {
  capture({ type: 'halt', id: 1, pausing: true })
  capture({ type: 'start', elapsedMs: 1_000 })
  capture({ type: 'halt', id: 2, pausing: false })
  await handOn()
  await handOn()
  expect(tracks.opened).toHaveLength(2)
  expect(tracks.finished.sort()).toEqual(['me 1', 'others 2'])
  expect(halted()).toEqual([1, 2])
})
