import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { speechProtocolsSchema, speechSessionSchema } from '@/lib/api/contracts/media/speech'
import { capture, meetingParams, recorderError } from '@/lib/api/contracts/meetings'

export const openMeetingSpeechSessionContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/speech-session',
  params: meetingParams,
  body: z.object({
    capture,
    track: z.enum(['me', 'others']),
    protocols: speechProtocolsSchema,
  }),
  response: { mode: 'json', schema: speechSessionSchema },
  error: recorderError,
})
