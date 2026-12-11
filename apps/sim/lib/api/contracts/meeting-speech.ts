import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { capture, meetingParams, recorderError } from '@/lib/api/contracts/meetings'

export const openMeetingSpeechSessionContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/speech-session',
  params: meetingParams,
  body: z.object({ capture, track: z.enum(['me', 'others']) }),
  response: {
    mode: 'json',
    schema: z.object({
      protocol: z.literal('elevenlabs-realtime'),
      /** Complete, and usable once. */
      url: z.string().startsWith('wss://'),
      sampleRate: z.literal(16_000),
      /** How long the session may stay open; open another before it ends. */
      maxDurationMs: z.number().int().positive(),
    }),
  },
  error: recorderError,
})
