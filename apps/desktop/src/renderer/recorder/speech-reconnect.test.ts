import { expect, it, vi } from 'vitest'
import { CHUNK_MS, range, RECONNECTING, useSpeechMeeting } from '@/test/speech-meeting'

// Waits out a silent connection for real; its own file so it runs beside the other speech files.
const meeting = useSpeechMeeting()

it('finds another connection when one has gone without a word, and sends it all again', async () => {
  meeting.speak(1)
  await vi.waitFor(() => expect(meeting.heard(0)).toEqual(range(0, 4)), 5_000)
  meeting.server.gone = true
  meeting.speak(10)
  const speaking = setInterval(() => meeting.speak(0.25), CHUNK_MS)
  await vi.waitFor(() => expect(meeting.events).toContainEqual(RECONNECTING), 25_000)
  clearInterval(speaking)
  meeting.server.gone = false
  await vi.waitFor(() => expect(meeting.heard(1)).toEqual(range(0, meeting.chunks)), 25_000)
  expect(meeting.opened).toBe(2)
  expect(meeting.events.filter(({ type }) => type === 'line')).toEqual([])
}, 60_000)
