import { MEETING_DOC_PARTS } from '@sim/realtime-protocol/rooms'
import { z } from 'zod'
import { persistFileDocResponseSchema } from '@/lib/api/contracts/file-doc'
import { defineRouteContract } from '@/lib/api/contracts/types'

const meetingDocParamsSchema = z.object({
  meetingId: z.string().min(1),
  part: z.enum(MEETING_DOC_PARTS),
})

export const meetingDocAccessContract = defineRouteContract({
  method: 'POST',
  path: '/api/internal/meeting-doc/[meetingId]/[part]/access',
  params: meetingDocParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      meetingId: z.string(),
      part: z.enum(MEETING_DOC_PARTS),
      /** The live document's identity; null before it is first opened. */
      docId: z.string().min(1).max(128).nullable(),
    }),
  },
})

export const meetingDocSeedContract = defineRouteContract({
  method: 'POST',
  path: '/api/internal/meeting-doc/[meetingId]/[part]/seed',
  params: meetingDocParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ update: z.string(), version: z.number().int().positive() }),
  },
})

export const meetingDocPersistContract = defineRouteContract({
  method: 'POST',
  path: '/api/internal/meeting-doc/[meetingId]/[part]/persist',
  params: meetingDocParamsSchema,
  body: z
    .object({
      docState: z
        .string()
        .min(1)
        .max(16 * 1024 * 1024),
      expectedVersion: z.number().int().positive().optional(),
    })
    .strict(),
  response: { mode: 'json', schema: persistFileDocResponseSchema },
})
