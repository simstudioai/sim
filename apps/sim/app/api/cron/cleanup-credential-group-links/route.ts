import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { runCleanupCredentialGroupLinks } from '@/background/cleanup-credential-group-links'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Retention sweep for the Credential Group connect flow: the workflow connection-request log
 * past the daily cap's window, and connect-page and self-enrollment links a day past expiry. A
 * table whose drain failed fails the run with a 500 once the other table has had its turn.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'Credential group link cleanup')
  if (authError) return authError

  const result = await runCleanupCredentialGroupLinks()
  if (result.failedTables.length > 0) {
    return NextResponse.json(
      { error: 'Failed to clean up credential group links', ...result },
      { status: 500 }
    )
  }
  return NextResponse.json({ success: true, ...result })
})
