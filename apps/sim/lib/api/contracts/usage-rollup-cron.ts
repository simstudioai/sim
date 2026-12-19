import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'

export const usageRollupMaintenanceContract = defineRouteContract({
  method: 'GET',
  path: '/api/cron/usage-rollup',
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      folded: z.number().int().nonnegative(),
      backfilled: z.number().int().nonnegative(),
      backfillComplete: z.boolean(),
      budgetExhausted: z.boolean(),
    }),
  },
})

export type UsageRollupMaintenanceResponse = z.output<
  typeof usageRollupMaintenanceContract.response.schema
>
