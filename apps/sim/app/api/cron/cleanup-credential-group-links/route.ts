import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { runCleanupCredentialGroupLinks } from '@/background/cleanup-credential-group-links'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const logger = createLogger('CleanupCredentialGroupLinksAPI')

/**
 * Retention sweep for the Credential Group connect flow: the workflow connection-request log
 * past the daily cap's window, and connect-page and self-enrollment links a day past expiry.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'Credential group link cleanup')
  if (authError) return authError

  try {
    const result = await runCleanupCredentialGroupLinks()
    return NextResponse.json({ success: true, ...result })
  } catch (error) {
    logger.error('Failed to clean up credential group links', { error })
    return NextResponse.json(
      { error: getErrorMessage(error, 'Failed to clean up credential group links') },
      { status: 500 }
    )
  }
})
