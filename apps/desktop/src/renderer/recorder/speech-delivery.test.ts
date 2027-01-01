import { connectSpeech } from '@sim/speech-protocol'
import { expect, it, vi } from 'vitest'
import { range, RECONNECTING, useSpeechMeeting } from '@/test/speech-meeting'

const meeting = useSpeechMeeting()

it('delivers half a minute held through an outage, once, over one slow connection', async () => {
  meeting.reachable = false
  meeting.speak(30)
  await vi.waitFor(() => expect(meeting.events).toContainEqual(RECONNECTING), 5_000)
  // Five times the speed of speech.
  meeting.server.bytesPerSecond = 5 * 43_000
  meeting.reachable = true
  await vi.waitFor(() => expect(meeting.heard(0)).toEqual(range(0, 120)), 25_000)
  meeting.speak(1)
  await vi.waitFor(() => expect(meeting.heard(0)).toEqual(range(0, 124)), 5_000)
  expect(meeting.opened).toBe(1)
}, 40_000)

it('passes on that two speakers were one', async () => {
  meeting.speak(1)
  await vi.waitFor(() => expect(meeting.heard(0)).toEqual(range(0, 4)), 5_000)
  const [session] = meeting.server.sessions
  session.send({ message_type: 'speakers_merged', from_speaker_id: 'a', to_speaker_id: 'b' })
  await vi.waitFor(() =>
    expect(meeting.events).toContainEqual(
      expect.objectContaining({ type: 'speakers-merged', from: 'a', to: 'b' })
    )
  )
})

it('settles a line still waiting for its times when its owner closes it', async () => {
  const segments: string[] = []
  const heard: string[] = []
  const session = {
    protocol: 'elevenlabs-realtime',
    url: `${meeting.server.url}&include_timestamps=true`,
    sampleRate: 16_000,
    maxDurationMs: 900_000,
  } as const
  const connection = connectSpeech(session, {
    onReady: () => {},
    onPartial: (text) => void heard.push(text),
    onSegment: ({ text }) => void segments.push(text),
    onSpeaker: () => {},
    onSpeakersMerged: () => {},
    onClosed: () => {},
  })
  await vi.waitFor(() => expect(meeting.server.sessions).toHaveLength(1))
  meeting.server.sessions[0].send({ message_type: 'committed_transcript', text: 'last words' })
  meeting.server.sessions[0].send({ message_type: 'partial_transcript', text: 'after' })
  await vi.waitFor(() => expect(heard).toEqual(['after']))
  connection.close()
  expect(segments).toEqual(['last words'])
})

it('says what did not fit', async () => {
  meeting.reachable = false
  meeting.speak(45)
  await vi.waitFor(() => expect(meeting.events).toContainEqual(RECONNECTING), 5_000)
  meeting.reachable = true
  await vi.waitFor(() => expect(meeting.heard(0)).toEqual(range(60, 180)), 25_000)
  expect(meeting.events).toContainEqual({
    type: 'line',
    line: { track: 'me', kind: 'gap', text: '', startMs: 0, endMs: 15_000 },
  })
}, 40_000)
