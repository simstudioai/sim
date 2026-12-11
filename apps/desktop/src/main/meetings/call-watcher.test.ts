import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CallWatcher } from '@/main/meetings/call-watcher'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const SIM_PID = 1
const ZOOM = { pid: 10, bundleId: 'us.zoom.xos' }
const CHROME = { pid: 11, bundleId: 'com.google.Chrome.helper' }
const SIM = { pid: SIM_PID, bundleId: 'ai.sim.desktop.helper' }
const SIRI = { pid: 12, bundleId: 'com.apple.CoreSpeech' }

let recording: boolean
let asked: string[]
let ended: number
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
  watcher = new CallWatcher({
    isRecording: () => recording,
    isSim: (pid) => pid === SIM_PID,
    onCall: (app) => asked.push(app),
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
    watcher.update([SIRI, { pid: 13, bundleId: 'us.zoom.xosimpostor' }])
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
