import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

export const openMeetingChatContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/chat',
  params: z.object({ id: organizationIdSchema, meetingId: z.uuid() }),
  response: { mode: 'json', schema: z.object({ chatId: z.uuid() }) },
})
