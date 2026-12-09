import { createLogger } from '@sim/logger'
import type { InternalErrorPolicy } from '@/lib/api/server/routes'
import {
  adminErrorEnvelope as adminError,
  adminOrchestrationErrorPolicy,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminSponsorshipLifecycleAPI')

/**
 * Answers a refused sponsorship change in the admin API's `{ error: { code, message } }` envelope,
 * as every admin route does; anything else is logged and answered with a static 500 naming the
 * change.
 */
export function sponsorshipLifecycleErrorPolicy(
  action: 'extend' | 'end' | 'convert'
): InternalErrorPolicy {
  return {
    project(error) {
      const refused = adminOrchestrationErrorPolicy.project(error)
      if (refused) return refused
      logger.error('Sponsorship lifecycle change failed', { action, error })
      return adminError(500, 'INTERNAL_ERROR', `Could not ${action} the sponsorship`)
    },
  }
}
