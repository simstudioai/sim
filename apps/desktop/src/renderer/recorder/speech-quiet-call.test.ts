import { expect, it, vi } from 'vitest'
import { RECONNECTING, useSpeechMeeting } from '@/test/speech-meeting'

// Sits through twenty seconds of silence for real; its own file so it runs beside the other
// speech files.
const meeting = useSpeechMeeting()

it('keeps one connection through a quiet call and a short pause in it', async () => {
  meeting.speak(1)
  await meeting.keepQuiet(17.5)
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + 11_000)
  await meeting.keepQuiet(3)
  expect(meeting.opened).toBe(1)
  expect(meeting.server.sessions.map(({ closed }) => closed)).toEqual([false])
  expect(meeting.events).not.toContainEqual(RECONNECTING)
}, 40_000)
