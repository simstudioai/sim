import { z } from 'zod'

/**
 * Rate-limit / usage envelope injected into every Family-A v1 response by
 * `createApiResponse` (see `app/api/v1/logs/meta.ts`). Mirrors the `UserLimits`
 * interface in that file. Shared here so logs, audit-logs, and workflows
 * contracts describe `limits` identically instead of each redefining it.
 */
export const v1UserLimitsSchema = z.object({
  workflowExecutionRateLimit: z.object({
    sync: z.object({
      requestsPerMinute: z.number(),
      maxBurst: z.number(),
      remaining: z.number(),
      resetAt: z.string(),
    }),
    async: z.object({
      requestsPerMinute: z.number(),
      maxBurst: z.number(),
      remaining: z.number(),
      resetAt: z.string(),
    }),
  }),
  usage: z.object({
    /** `null` when the caller's permission group withholds spend (`logs.cost`). */
    currentPeriodCost: z.number().nullable(),
    limit: z.number(),
    plan: z.string(),
    isExceeded: z.boolean(),
  }),
})
