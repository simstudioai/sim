import { describe, expect, it } from 'vitest'
import type { DesktopMeetingRecording } from './index'
import { describeRecording } from './meetings'

const RECORDING: DesktopMeetingRecording = {
  organizationId: 'organization',
  meetingId: 'meeting',
  title: 'Standup',
  phase: 'recording',
  startedAt: '2026-01-01T00:00:00.000Z',
  elapsedMs: 0,
  capture: 1,
  tracks: { me: 'live', others: 'live' },
  connection: 'online',
  unsentLines: 0,
  notice: null,
  prompt: null,
  resumableUntil: null,
}

describe('describeRecording', () => {
  it('says nothing about a notice it has not heard of', () => {
    const notice = 'from_a_newer_app' as DesktopMeetingRecording['notice']
    expect(describeRecording({ ...RECORDING, notice })).toBeNull()
  })

  it('says so when this Mac cannot keep what it has yet to send', () => {
    const recording = { ...RECORDING, unsentLines: 1, cannotSave: true }
    expect(describeRecording(recording)?.text).toMatch(/can't save/i)
  })

  it.each([
    [{ me: 'reconnecting', others: 'reconnecting' }, 'recording', /paused/],
    [{ me: 'live', others: 'reconnecting' }, 'recording', /being saved/],
    // Nothing has gone wrong with transcription yet, or nothing is to be transcribed.
    [{ me: 'starting', others: 'starting' }, 'recording', /being saved/],
    [{ me: 'reconnecting', others: 'reconnecting' }, 'paused', /being saved/],
  ] as const)('says transcription is paused only while it is: %o, %s', (tracks, phase, text) => {
    const message = describeRecording({ ...RECORDING, connection: 'reconnecting', tracks, phase })
    expect(message?.text).toMatch(text)
  })

  it.each([
    [{ me: 'silent', others: 'live' }, /can't hear your microphone/, 'microphone'],
    [{ me: 'silent', others: 'reconnecting' }, /hasn't heard anything/, 'microphone'],
    // The call is quiet too: the meeting is, and no microphone setting would change that.
    [{ me: 'silent', others: 'silent' }, /hasn't heard anything/, undefined],
  ] as const)(
    'points to the microphone settings only where they may help: %o',
    (tracks, text, settings) => {
      const message = describeRecording({ ...RECORDING, tracks })
      expect(message?.text).toMatch(text)
      expect(message?.settings).toBe(settings)
    }
  )

  it.each([
    [{ me: 'live', others: 'untranscribed' }, 'others'],
    // The other track failing must not make it "only your microphone": nothing is transcribed.
    [{ me: 'untranscribed', others: 'failed' }, 'me'],
  ] as const)(
    'offers a retry, not privacy settings, for a track heard but never transcribed: %o',
    (tracks, track) => {
      expect(describeRecording({ ...RECORDING, tracks })).toEqual({
        text: expect.stringMatching(/can't transcribe/),
        remedy: { type: 'retry', track },
      })
    }
  )

  it('says transcription will pick up again while only speech-to-text is out of reach', () => {
    const tracks = { me: 'live', others: 'reconnecting' } as const
    expect(describeRecording({ ...RECORDING, tracks })?.text).toMatch(/pick up/)
    expect(describeRecording({ ...RECORDING, tracks, phase: 'paused' })).toBeNull()
  })
})
