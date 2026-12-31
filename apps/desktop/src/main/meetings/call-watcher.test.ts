import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CallWatcher } from '@/main/meetings/call-watcher'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const SIM_PID = 1
const using = (pid: number, bundleId: string) => ({ pid, bundleId, input: true, output: true })
const ZOOM = using(10, 'us.zoom.xos')
const CHROME = using(11, 'com.google.Chrome.helper')
const SIM = using(SIM_PID, 'ai.sim.desktop.helper')
const SIRI = using(12, 'com.apple.CoreSpeech')
/** Muted in an app that then lets go of the microphone, or simply playing something. */
const ZOOM_PLAYING = { ...ZOOM, input: false }
const CHROME_PLAYING = { ...CHROME, input: false }

let recording: boolean
let asked: string[]
let ended: number
let questions: number
let withdrawn: number
let running: Set<number>
let watcher: CallWatcher

function record(next: boolean): void {
  recording = next
  watcher.recordingChanged()
}

beforeEach(() => {
  vi.useFakeTimers()
  recording = false
  asked = []
  ended = 0
  questions = 0
  withdrawn = 0
  running = new Set([ZOOM.pid, CHROME.pid])
  watcher = new CallWatcher({
    isRecording: () => recording,
    simPids: () => new Set([SIM_PID]),
    isRunning: (pid) => running.has(pid),
    onCall: (app) => asked.push(app),
    onCallOver: () => {},
    onCallQuiet: () => {
      questions += 1
    },
    onCallBack: () => {
      withdrawn += 1
    },
    onCallEnded: () => {
      ended += 1
    },
  })
})

afterEach(() => {
  watcher.reset()
  vi.useRealTimers()
})

describe('offering to record', () => {
  it('asks once a call has lasted a few seconds, and only once for that call', () => {
    watcher.update([ZOOM])
    vi.advanceTimersByTime(4 * SECOND)
    expect(asked).toEqual([])
    vi.advanceTimersByTime(SECOND)
    expect(asked).toEqual(['Zoom'])

    // Muting, or changing headsets, lets go of the microphone for a while.
    watcher.update([])
    vi.advanceTimersByTime(50 * SECOND)
    watcher.update([ZOOM])
    vi.advanceTimersByTime(10 * MINUTE)
    expect(asked).toEqual(['Zoom'])

    watcher.update([])
    vi.advanceTimersByTime(MINUTE)
    watcher.update([ZOOM])
    vi.advanceTimersByTime(5 * SECOND)
    expect(asked).toEqual(['Zoom', 'Zoom'])
  })

  it('ignores a microphone test, and everything that is not a call', () => {
    watcher.update([ZOOM, SIRI])
    vi.advanceTimersByTime(3 * SECOND)
    watcher.update([SIRI, using(13, 'us.zoom.xosimpostor')])
    vi.advanceTimersByTime(MINUTE)
    expect(asked).toEqual([])
  })

  it('stays quiet while Sim has the microphone, then asks', () => {
    watcher.update([SIM, CHROME])
    vi.advanceTimersByTime(MINUTE)
    expect(asked).toEqual([])
    watcher.update([CHROME])
    vi.advanceTimersByTime(SECOND)
    expect(asked).toEqual(['Google Chrome'])
  })

  it('stays quiet about a call being recorded, and after it is stopped early', () => {
    watcher.update([ZOOM])
    record(true)
    vi.advanceTimersByTime(MINUTE)
    record(false)
    vi.advanceTimersByTime(MINUTE)
    expect(asked).toEqual([])
  })
})

describe('ending a recording', () => {
  it('ends it a minute after the call does', () => {
    watcher.update([ZOOM])
    record(true)
    vi.advanceTimersByTime(30 * MINUTE)
    watcher.update([])
    vi.advanceTimersByTime(59 * SECOND)
    expect(ended).toBe(0)
    vi.advanceTimersByTime(SECOND)
    expect(ended).toBe(1)
  })

  it('counts a call joined after the recording began, and its microphone coming back', () => {
    record(true)
    vi.advanceTimersByTime(5 * MINUTE)
    watcher.update([ZOOM])
    vi.advanceTimersByTime(5 * MINUTE)
    watcher.update([])
    vi.advanceTimersByTime(30 * SECOND)
    watcher.update([ZOOM])
    vi.advanceTimersByTime(5 * MINUTE)
    expect(ended).toBe(0)
    watcher.update([])
    vi.advanceTimersByTime(MINUTE)
    expect(ended).toBe(1)
    expect(asked).toEqual([])
  })

  it('leaves a meeting in a room alone, whatever briefly uses the microphone', () => {
    record(true)
    watcher.update([CHROME])
    vi.advanceTimersByTime(20 * SECOND)
    watcher.update([])
    vi.advanceTimersByTime(MINUTE)
    expect(ended).toBe(0)
  })

  it('waits for the last of several calls', () => {
    watcher.update([ZOOM])
    record(true)
    vi.advanceTimersByTime(10 * MINUTE)
    watcher.update([ZOOM, CHROME])
    vi.advanceTimersByTime(10 * SECOND)
    watcher.update([CHROME])
    vi.advanceTimersByTime(2 * MINUTE)
    expect(ended).toBe(0)
    watcher.update([])
    vi.advanceTimersByTime(MINUTE)
    expect(ended).toBe(1)
  })

  it('does not end the next recording for the last one’s call', () => {
    watcher.update([ZOOM])
    record(true)
    vi.advanceTimersByTime(10 * MINUTE)
    watcher.update([])
    vi.advanceTimersByTime(30 * SECOND)
    record(false)
    record(true)
    vi.advanceTimersByTime(5 * MINUTE)
    expect(ended).toBe(0)
  })
})

describe('asking whether a call is over', () => {
  /** Ten minutes into recording a call. */
  beforeEach(() => {
    watcher.update([ZOOM])
    record(true)
    vi.advanceTimersByTime(10 * MINUTE)
  })

  it('asks, rather than ends, when the app plays on without its microphone', () => {
    watcher.update([ZOOM_PLAYING])
    vi.advanceTimersByTime(59 * SECOND)
    expect(questions).toBe(0)
    vi.advanceTimersByTime(SECOND)
    expect(questions).toBe(1)
    vi.advanceTimersByTime(30 * MINUTE)
    expect([questions, ended]).toEqual([1, 0])
  })

  it('takes the question back when someone unmutes, and asks again the next time', () => {
    watcher.update([ZOOM_PLAYING])
    vi.advanceTimersByTime(MINUTE)
    watcher.update([ZOOM])
    expect(withdrawn).toBe(1)
    vi.advanceTimersByTime(MINUTE)
    watcher.update([ZOOM_PLAYING])
    vi.advanceTimersByTime(MINUTE)
    expect([questions, ended]).toEqual([2, 0])
  })

  it('does not ask about someone who mutes for a moment', () => {
    for (let i = 0; i < 10; i += 1) {
      watcher.update([ZOOM_PLAYING])
      vi.advanceTimersByTime(40 * SECOND)
      watcher.update([ZOOM])
      vi.advanceTimersByTime(SECOND)
    }
    expect([questions, ended]).toEqual([0, 0])
  })

  it('ends it soon after the app quits, but not when the app comes straight back', () => {
    running.delete(ZOOM.pid)
    watcher.update([])
    vi.advanceTimersByTime(8 * SECOND)
    running.add(14)
    watcher.update([{ ...ZOOM, pid: 14 }])
    vi.advanceTimersByTime(MINUTE)
    expect(ended).toBe(0)
    running.delete(14)
    watcher.update([])
    vi.advanceTimersByTime(10 * SECOND)
    expect(ended).toBe(1)
  })

  it('ends it once the app falls silent too', () => {
    watcher.update([ZOOM_PLAYING])
    vi.advanceTimersByTime(2 * MINUTE)
    watcher.update([])
    vi.advanceTimersByTime(MINUTE)
    expect([questions, ended]).toEqual([1, 1])
  })

  it('leaves the recording alone after being told to keep it, whatever plays or stops', () => {
    watcher.update([ZOOM_PLAYING])
    vi.advanceTimersByTime(MINUTE)
    watcher.keepRecording()
    watcher.update([ZOOM_PLAYING, CHROME_PLAYING])
    vi.advanceTimersByTime(10 * MINUTE)
    watcher.update([])
    vi.advanceTimersByTime(10 * MINUTE)
    expect([questions, ended]).toEqual([1, 0])
  })

  it('counts nothing a browser merely plays', () => {
    watcher.update([ZOOM, CHROME_PLAYING])
    vi.advanceTimersByTime(MINUTE)
    watcher.update([ZOOM])
    vi.advanceTimersByTime(5 * MINUTE)
    expect([questions, ended]).toEqual([0, 0])
  })
})

it('offers a second call in an app that played on after the first', () => {
  watcher.update([CHROME])
  vi.advanceTimersByTime(5 * SECOND)
  watcher.update([CHROME_PLAYING])
  vi.advanceTimersByTime(10 * MINUTE)
  watcher.update([CHROME])
  vi.advanceTimersByTime(5 * SECOND)
  expect(asked).toEqual(['Google Chrome', 'Google Chrome'])
})

it('does not count a short use of the microphone as a call, however long the app plays on', () => {
  record(true)
  watcher.update([CHROME])
  vi.advanceTimersByTime(10 * SECOND)
  watcher.update([CHROME_PLAYING])
  vi.advanceTimersByTime(10 * MINUTE)
  watcher.update([{ ...CHROME_PLAYING }, ZOOM_PLAYING])
  watcher.update([])
  vi.advanceTimersByTime(10 * MINUTE)
  expect([questions, ended]).toEqual([0, 0])
})
