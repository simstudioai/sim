import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { SELF_CHECK_NAMES, SELF_CHECK_STATUSES } from '@/lib/self-check/types'

const flagSchema = z.enum(['0', '1']).optional()

const selfCheckQuerySchema = z
  .object({
    /** Runs user code in a sandbox and checks it is confined (Kubernetes provider only). */
    sandbox: flagSchema,
    /** Checks the realtime server's health endpoint. */
    realtime: flagSchema,
    /** Checks the Mothership's health endpoint, which answers only once its license is valid. */
    mothership: flagSchema,
  })
  .strict()

const selfCheckResponseSchema = z.object({
  ok: z.boolean(),
  checks: z.array(
    z.object({
      name: z.enum(SELF_CHECK_NAMES),
      status: z.enum(SELF_CHECK_STATUSES),
      durationMs: z.number().int().min(0),
      detail: z.string().max(500),
    })
  ),
})

export type SelfCheckResponse = z.output<typeof selfCheckResponseSchema>

/** 200 when every check passed, warned, or was skipped; 503 when any failed. */
export const selfCheckContract = defineRouteContract({
  method: 'GET',
  path: '/api/cron/self-check',
  query: selfCheckQuerySchema,
  response: { mode: 'json', schema: selfCheckResponseSchema, status: [200, 503] },
})
