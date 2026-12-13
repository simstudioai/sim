import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { MEETING_SHARE_BATCH_MAX } from '@/lib/meetings/constants'

const userId = z.string().min(1, 'User ID is required').max(255)
const params = z.object({ id: organizationIdSchema, meetingId: z.uuid() })
const personParams = params.extend({ userId })

const people = z.array(
  z.object({
    userId: z.string(),
    name: z.string(),
    email: z.string(),
    image: z.string().nullable(),
  })
)

export const listMeetingSharesContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meetings/[meetingId]/shares',
  params,
  response: { mode: 'json', schema: z.object({ people }) },
})

export const shareMeetingContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/shares',
  params,
  body: z.object({ userIds: z.array(userId).min(1).max(MEETING_SHARE_BATCH_MAX) }),
  response: {
    mode: 'json',
    schema: z.object({
      /** Everyone the meeting is now shared with. */
      people,
      /** User ids of those just given access whose email was not sent. */
      emailFailedFor: z.array(z.string()),
    }),
  },
})

export const unshareMeetingContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/meetings/[meetingId]/shares/[userId]',
  params: personParams,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})

export const resendMeetingShareEmailContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/shares/[userId]/resend',
  params: personParams,
  response: { mode: 'json', schema: z.object({ sent: z.boolean() }) },
})
