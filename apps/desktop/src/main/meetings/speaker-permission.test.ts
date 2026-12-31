import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** What the person is asked, and how they answer: 0 allows, 1 is "Not now". */
const dialog = vi.hoisted(() => ({ asked: 0, answer: 0 }))
vi.mock('@/main/dialogs', () => ({
  showShellDialog: async ({ signal }: { signal?: AbortSignal }) => {
    dialog.asked++
    return { response: signal?.aborted ? 1 : dialog.answer, checkboxChecked: false }
  },
}))

import { SpeakerNamesAsk } from '@/main/meetings/speaker-permission'

let choice: boolean | undefined
let trusted: boolean
let inCall: boolean
let requested: number
let ask: SpeakerNamesAsk

beforeEach(() => {
  vi.useFakeTimers()
  dialog.asked = 0
  dialog.answer = 0
  choice = undefined
  trusted = false
  inCall = true
  requested = 0
  ask = new SpeakerNamesAsk({
    choice: () => choice,
    choose: (enabled) => {
      choice = enabled
    },
    inSupportedCall: () => inCall,
    isTrusted: () => trusted,
    requestAccess: () => {
      requested++
    },
  })
})

afterEach(() => {
  ask.dispose()
  vi.useRealTimers()
})

describe('SpeakerNamesAsk', () => {
  it('asks a few seconds into the first recording of a call, once', async () => {
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(dialog.asked).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(dialog.asked).toBe(1)
    expect(choice).toBe(true)
    expect(requested).toBe(1)
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dialog.asked).toBe(1)
  })

  it('turns it off and never asks again after "Not now"', async () => {
    dialog.answer = 1
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(choice).toBe(false)
    expect(requested).toBe(0)
    ask.recordingChanged(false)
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dialog.asked).toBe(1)
  })

  it('turns it off at the end of the recording when macOS was never allowed', async () => {
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(choice).toBe(true)
    ask.recordingChanged(false)
    expect(choice).toBe(false)
  })

  it('keeps it on when macOS was allowed during the recording', async () => {
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(5_000)
    trusted = true
    ask.recordingChanged(false)
    expect(choice).toBe(true)
  })

  it('asks nothing of macOS when Sim is already allowed', async () => {
    trusted = true
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(choice).toBe(true)
    expect(requested).toBe(0)
  })

  it('waits for a call in Zoom, Meet or Teams, and asks at the next recording if this one ends first', async () => {
    inCall = false
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dialog.asked).toBe(0)
    ask.recordingChanged(false)
    inCall = true
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(dialog.asked).toBe(1)
  })

  it('asks no one who has already chosen', async () => {
    choice = false
    ask.recordingChanged(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dialog.asked).toBe(0)
  })
})
