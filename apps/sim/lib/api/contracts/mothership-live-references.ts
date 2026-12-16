import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  LiveReferencesRequest,
  LiveReferencesResponse,
} from '@/lib/mothership/generated/chat-policy'

export const readLiveReferencesContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/live-references',
  body: LiveReferencesRequest,
  response: { mode: 'json', schema: LiveReferencesResponse },
})
