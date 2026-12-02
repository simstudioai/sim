import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { LIVE_SEARCH_PROVIDER_IDS } from '@/lib/sim-search/live/provider-catalog'

/** Where in the organization a person opened a Search result: its results or one of its chats. */
export const searchOpenSurfaceSchema = z.enum(['search', 'assistant', 'agent'])
export type SearchOpenSurface = z.output<typeof searchOpenSurfaceSchema>

export const recordSearchOpenBodySchema = z.object({
  connectorType: z.enum(LIVE_SEARCH_PROVIDER_IDS),
  surface: searchOpenSurfaceSchema,
})
export type RecordSearchOpenBody = z.input<typeof recordSearchOpenBodySchema>

export const recordSearchOpenContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/search/opens',
  params: z.object({ id: organizationIdSchema }),
  body: recordSearchOpenBodySchema,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
