import { type NextRequest, NextResponse } from 'next/server'
import { type SelfCheckResponse, selfCheckContract } from '@/lib/api/contracts/self-check'
import { parseRequest } from '@/lib/api/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { runSelfCheck } from '@/lib/self-check/run'

export const dynamic = 'force-dynamic'
/** Above the sandbox check's own budget, so a slow sandbox start still reports. */
export const maxDuration = 300

/**
 * Post-install self-check for self-hosted deployments, called by the Helm chart's `helm test`
 * hook with the cron secret. 200 when nothing failed, 503 otherwise; the body is always the report.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'Self-check')
  if (authError) return authError

  const parsed = await parseRequest(selfCheckContract, request, {})
  if (!parsed.success) return parsed.response

  const report: SelfCheckResponse = await runSelfCheck({
    sandbox: parsed.data.query.sandbox === '1',
    realtime: parsed.data.query.realtime === '1',
    mothership: parsed.data.query.mothership === '1',
  })
  return NextResponse.json(report, { status: report.ok ? 200 : 503 })
})
