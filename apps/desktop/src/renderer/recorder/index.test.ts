import { beforeEach, expect, it, vi } from 'vitest'
import { type CaptureCommand, type CaptureEvent, PAUSE_LINGER_MS } from '@/shared/meeting-capture'

interface FakeSpeech {
  of: string
  flush(): Promise<void>
  finish(): Promise<void>
  applyKeyterms(): void
}

/** Each track's sound, which takes as long as a test says to hand on its last. */
const tracks = vi.hoisted(() => ({
  releases: [] as (() => void)[],
  finished: [] as string[],
  /** Each track opened, with what was transcribing it before, if anything, and its microphone. */
  opened: [] as { name: string; speech: unknown; microphone: string | null }[],
  /** What each track was told to do, by name. */
  told: [] as string[],
  /** How each track opened reads the meeting's key terms, by name. */
  keyterms: new Map<string, () => readonly string[] | null>(),
  /** Holds back the next flush until the test lets it go. */
  flushing: null as Promise<void> | null,
}))
vi.mock('@/renderer/recorder/capture-track', () => ({
  CaptureTrack: class {
    private readonly speech: FakeSpeech
    constructor(
      private readonly name: string,
      _clock: unknown,
      _api: unknown,
      earlier: FakeSpeech | null,
      microphone: string | null,
      keyterms: () => readonly string[] | null
    ) {
      tracks.opened.push({ name, speech: earlier, microphone })
      tracks.keyterms.set(name, keyterms)
      this.speech = earlier ?? {
        of: `${name} ${tracks.opened.length}`,
        flush: async () => {},
        finish: async () => void tracks.finished.push(this.speech.of),
        applyKeyterms: () => void tracks.told.push(`${keyterms()} for the speech of ${name}`),
      }
    }
    open() {
      tracks.told.push(`open ${this.name}`)
    }
    retryTranscription() {
      tracks.told.push(`retry transcription on ${this.name}`)
    }
    switchMicrophone(microphone: string | null) {
      tracks.told.push(`use ${microphone} on ${this.name}`)
    }
    devicesChanged() {
      tracks.told.push(`devices changed on ${this.name}`)
    }
    applyKeyterms() {
      tracks.told.push(`${tracks.keyterms.get(this.name)?.()} on ${this.name}`)
    }
    async flush() {
      tracks.told.push(`flush ${this.name}`)
      await tracks.flushing
    }
    release() {
      return new Promise((resolve) => tracks.releases.push(() => resolve(this.speech)))
    }
  },
}))

/** The audio keepers made, by track, and what each was told. */
const keepers = vi.hoisted(() => ({
  made: [] as string[],
  log: [] as string[],
  /** Holds back finishing until the test lets it go. */
  finishing: null as Promise<void> | null,
}))
vi.mock('@/renderer/recorder/audio-keeper', () => ({
  AudioKeeper: class {
    constructor(private readonly name: string) {
      keepers.made.push(name)
    }
    push() {}
    async flush() {
      keepers.log.push(`flush ${this.name}`)
    }
    async finish() {
      await keepers.finishing
      keepers.log.push(`finish ${this.name}`)
    }
  },
}))

const sent: CaptureEvent[] = []
let capture: (command: CaptureCommand) => unknown
/** The Mac's inputs, as `enumerateDevices` lists them, and what tells the page they changed. */
let devices: Partial<MediaDeviceInfo>[]
let deviceChanged: () => void

const halted = () => sent.flatMap((event) => (event.type === 'halted' ? [event.id] : []))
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
  tracks.told = []
  tracks.keyterms.clear()
  tracks.flushing = null
  keepers.made = []
  keepers.log = []
  keepers.finishing = null
  const page: Record<string, unknown> = {
    simRecorder: { send: (event: CaptureEvent) => sent.push(event), openSpeechSession: vi.fn() },
    setTimeout,
    clearTimeout,
  }
  vi.stubGlobal('window', page)
  devices = []
  vi.stubGlobal('navigator', {
    mediaDevices: {
      enumerateDevices: async () => devices,
      addEventListener: (_type: 'devicechange', listener: () => void) => {
        deviceChanged = listener
      },
    },
  })
  await import('@/renderer/recorder/index')
  capture = page.meetingCapture as typeof capture
  capture({ type: 'start', elapsedMs: 0, microphone: null, keepAudio: false })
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
  capture({ type: 'start', elapsedMs: 1_000, microphone: null, keepAudio: false })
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
  capture({ type: 'start', elapsedMs: 1_000, microphone: null, keepAudio: false })
  capture({ type: 'halt', id: 2, pausing: false })
  await handOn()
  await handOn()
  expect(tracks.opened).toHaveLength(2)
  expect(tracks.finished.sort()).toEqual(['me 1', 'others 2'])
  expect(halted()).toEqual([1, 2])
})

it("forgets a meeting's key terms once it ends, so the next meeting starts without them", async () => {
  capture({ type: 'keyterms', keyterms: ['Dana Kim'] })
  capture({ type: 'halt', id: 1, pausing: false })
  await handOn()
  tracks.keyterms.clear()
  capture({ type: 'start', elapsedMs: 0, microphone: null, keepAudio: false })
  await handOn()
  expect([...tracks.keyterms.values()].map((keyterms) => keyterms())).toEqual([null, null])
})

it('has every track listen for the key terms, paused ones and those started later too', async () => {
  tracks.told = []
  capture({ type: 'keyterms', keyterms: ['Dana Kim'] })
  expect(tracks.told).toEqual(['Dana Kim on me', 'Dana Kim on others'])
  capture({ type: 'halt', id: 1, pausing: true })
  await handOn()
  tracks.told = []
  capture({ type: 'keyterms', keyterms: ['Dana Kim', 'Sim'] })
  expect(tracks.told.sort()).toEqual([
    'Dana Kim,Sim for the speech of me',
    'Dana Kim,Sim for the speech of others',
  ])
  capture({ type: 'start', elapsedMs: 1_000, microphone: null, keepAudio: false })
  await handOn()
  expect([...tracks.keyterms.values()].map((keyterms) => keyterms())).toEqual([
    ['Dana Kim', 'Sim'],
    ['Dana Kim', 'Sim'],
  ])
})

it('opens again only the track it is asked to, and has both try speech-to-text again', () => {
  tracks.told = []
  capture({ type: 'retry', track: 'others' })
  expect(tracks.told).toEqual([
    'retry transcription on me',
    'retry transcription on others',
    'open others',
  ])
})

it('settles what is being said on every track, and says when it has', async () => {
  let done = () => {}
  tracks.flushing = new Promise((resolve) => {
    done = resolve
  })
  let flushed = false
  void Promise.resolve(capture({ type: 'flush' })).then(() => {
    flushed = true
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(tracks.told.filter((told) => told.startsWith('flush'))).toEqual([
    'flush me',
    'flush others',
  ])
  expect(flushed).toBe(false)
  done()
  await vi.advanceTimersByTimeAsync(0)
  expect(flushed).toBe(true)
})

it('lets the sessions of a pause go once nobody resumes it', async () => {
  capture({ type: 'halt', id: 1, pausing: true })
  await handOn()
  await vi.advanceTimersByTimeAsync(PAUSE_LINGER_MS - 1)
  expect(tracks.finished).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(tracks.finished.sort()).toEqual(['me 1', 'others 2'])
})

it('hears only the person through the microphone they chose, then the one they switch to', async () => {
  capture({ type: 'start', elapsedMs: 1_000, microphone: 'usb', keepAudio: false })
  await handOn()
  expect(tracks.opened.slice(2).map(({ name, microphone }) => `${name} ${microphone}`)).toEqual([
    'me usb',
    'others null',
  ])
  tracks.told = []
  capture({ type: 'microphone', microphone: 'headset' })
  expect(tracks.told).toEqual(['use headset on me'])
})

it('waits for a burst of device changes to settle, then names the microphones it may use', async () => {
  devices = [
    { kind: 'audioinput', deviceId: 'default', label: 'Default - USB Mic', groupId: 'usb' },
    { kind: 'audioinput', deviceId: 'usb', label: 'USB Mic', groupId: 'usb' },
    { kind: 'audiooutput', deviceId: 'speakers', label: 'Speakers', groupId: 'mac' },
  ]
  sent.length = 0
  tracks.told = []
  for (let change = 0; change < 5; change++) {
    deviceChanged()
    await vi.advanceTimersByTimeAsync(100)
  }
  expect(tracks.told).toEqual([])
  await vi.advanceTimersByTimeAsync(500)
  expect(tracks.told).toEqual(['devices changed on me'])
  expect(sent).toEqual([
    { type: 'microphones', microphones: [{ deviceId: 'usb', label: 'USB Mic' }] },
  ])
})

it('names no microphone while their names are withheld', async () => {
  devices = [{ kind: 'audioinput', deviceId: 'usb', label: '', groupId: 'usb' }]
  sent.length = 0
  deviceChanged()
  await vi.advanceTimersByTimeAsync(500)
  expect(sent).toEqual([{ type: 'microphones', microphones: [] }])
})

it('waits for the next change of devices when they cannot be listed', async () => {
  vi.stubGlobal('navigator', {
    mediaDevices: { enumerateDevices: async () => Promise.reject(new Error('NotAllowedError')) },
  })
  sent.length = 0
  tracks.told = []
  deviceChanged()
  await vi.advanceTimersByTimeAsync(500)
  expect(sent).toEqual([])
  expect(tracks.told).toEqual([])
})

it('keeps each track’s audio through a pause, and hands all of it on before saying it stopped', async () => {
  capture({ type: 'start', elapsedMs: 0, microphone: null, keepAudio: true })
  await handOn()
  capture({ type: 'halt', id: 1, pausing: true })
  await handOn()
  expect(halted()).toEqual([1])
  expect(keepers.log.sort()).toEqual(['flush me', 'flush others'])

  capture({ type: 'start', elapsedMs: 5_000, microphone: null, keepAudio: true })
  await handOn()
  keepers.log = []
  let finished = () => {}
  keepers.finishing = new Promise((resolve) => {
    finished = resolve
  })
  capture({ type: 'halt', id: 2, pausing: false })
  await handOn()
  await handOn()
  expect(halted()).toEqual([1])
  finished()
  await vi.advanceTimersByTimeAsync(0)
  expect(halted()).toEqual([1, 2])
  expect(keepers.made).toEqual(['me', 'others'])
  expect(keepers.log.sort()).toEqual(['finish me', 'finish others'])
})

it('keeps a meeting started while the last is still stopping apart from its audio', async () => {
  capture({ type: 'start', elapsedMs: 0, microphone: null, keepAudio: true })
  await handOn()
  capture({ type: 'halt', id: 1, pausing: false })
  capture({ type: 'start', elapsedMs: 0, microphone: null, keepAudio: true })
  await handOn()
  await handOn()
  expect(halted()).toEqual([1])
  expect(keepers.made).toEqual(['me', 'others', 'me', 'others'])
  expect(keepers.log.sort()).toEqual(['finish me', 'finish others'])
})

it('keeps no audio of a meeting whose organization does not have it transcribed again', async () => {
  capture({ type: 'halt', id: 1, pausing: false })
  await handOn()
  expect(halted()).toEqual([1])
  expect(keepers.made).toEqual([])
})
