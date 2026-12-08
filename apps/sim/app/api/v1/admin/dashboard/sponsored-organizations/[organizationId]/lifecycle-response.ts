import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { NextResponse } from 'next/server'
import { SponsorshipLifecycleError } from '@/lib/billing/sponsorships/lifecycle'
import {
  adminBadRequestResponse,
  adminConflictResponse,
  adminForbiddenResponse,
  adminInternalErrorResponse,
  adminNotFoundResponse,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminSponsorshipLifecycleAPI')

/** Maps a refused sponsorship change to its admin response; anything else is a 500. */
export function sponsorshipLifecycleErrorResponse(error: unknown, action: string): NextResponse {
  if (error instanceof SponsorshipLifecycleError) {
    switch (error.code) {
      case 'not_found':
        return adminNotFoundResponse('Live sponsorship')
      case 'conflict':
        return adminConflictResponse(error.message)
      case 'forbidden':
        return adminForbiddenResponse(error.message)
      case 'invalid':
        return adminBadRequestResponse(error.message)
    }
  }
  logger.error('Sponsorship lifecycle change failed', { action, error })
  return adminInternalErrorResponse(getErrorMessage(error, `Could not ${action} the sponsorship`))
}
