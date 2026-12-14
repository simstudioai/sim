import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'

export const sweepPeopleDirectoriesContract = defineRouteContract({
  method: 'GET',
  path: '/api/cron/people-directory-sync',
  response: {
    mode: 'json',
    schema: z.object({
      attempted: z.number().int().nonnegative(),
      slackIdentitiesRefreshed: z.number().int().nonnegative(),
      /** The sweeps that failed; each is logged, and the other's count still reported. */
      failed: z.array(z.enum(['directories', 'slackIdentities'])).optional(),
    }),
  },
})
