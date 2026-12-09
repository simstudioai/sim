import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  inlineImageRequestIdSchema,
  inlineImageSourceSchema,
} from '@/lib/mothership/chat/inline-image-reference'

const inlineChatImageParamsSchema = z.object({
  chatId: inlineImageRequestIdSchema,
  requestId: inlineImageRequestIdSchema,
})
const inlineChatImageQuerySchema = z.object({ path: inlineImageSourceSchema })
export const getInlineChatImageContract = defineRouteContract({
  method: 'GET',
  path: '/api/mothership/chats/[chatId]/images/[requestId]',
  params: inlineChatImageParamsSchema,
  query: inlineChatImageQuerySchema,
  response: { mode: 'binary' },
})
