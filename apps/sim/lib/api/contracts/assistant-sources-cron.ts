import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'

export const sweepAssistantAccessSyncsContract = defineRouteContract({
  method: 'GET',
  path: '/api/cron/assistant-access-sync',
  response: {
    mode: 'json',
    schema: z.object({
      /** Accounts whose owner left, connection is gone, or organization blocks personal connections. */
      withdrawn: z.number().int().nonnegative(),
      /** Accounts the crawler was newly bound to. */
      bound: z.number().int().nonnegative(),
      started: z.number().int().nonnegative(),
    }),
  },
})

export const sweepAssistantNodeRefreshesContract = defineRouteContract({
  method: 'GET',
  path: '/api/cron/assistant-node-refresh',
  response: { mode: 'json', schema: z.object({ started: z.boolean() }) },
})
