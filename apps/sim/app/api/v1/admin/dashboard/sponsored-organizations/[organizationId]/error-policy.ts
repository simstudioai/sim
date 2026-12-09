import { createLogger } from '@sim/logger'
import type { InternalErrorPolicy } from '@/lib/api/server/routes'
import { SponsorshipLifecycleError } from '@/lib/billing/sponsorships/lifecycle'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { adminErrorEnvelope as adminError } from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminSponsorshipLifecycleAPI')

/**
 * Keeps the admin API's `{ error: { code, message } }` envelope for a refused sponsorship change;
 * anything else is logged and answered with a static 500 naming the change.
 */
export function sponsorshipLifecycleErrorPolicy(
  action: 'extend' | 'end' | 'convert'
): InternalErrorPolicy {
  return {
    project(error) {
      if (error instanceof SponsorshipLifecycleError) {
        switch (error.code) {
          case 'not_found':
            return adminError(404, 'NOT_FOUND', 'Live sponsorship not found')
          case 'conflict':
            return adminError(409, 'CONFLICT', error.message)
          case 'forbidden':
            return adminError(403, 'FORBIDDEN', error.message)
          case 'validation':
            return adminError(400, 'BAD_REQUEST', error.message)
        }
      }
      if (error instanceof OrchestrationError && error.code === 'forbidden') {
        return adminError(403, 'FORBIDDEN', error.message)
      }
      logger.error('Sponsorship lifecycle change failed', { action, error })
      return adminError(500, 'INTERNAL_ERROR', `Could not ${action} the sponsorship`)
    },
  }
}
