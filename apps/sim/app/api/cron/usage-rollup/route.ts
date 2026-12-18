import { type NextRequest, NextResponse } from 'next/server'
import {
  type UsageRollupMaintenanceResponse,
  usageRollupMaintenanceContract,
} from '@/lib/api/contracts/usage-rollup-cron'
import { parseRequest } from '@/lib/api/server/validation'
import { verifyCronAuth } from '@/lib/auth/internal'
import { runUsageRollupMaintenance } from '@/lib/billing/usage-rollup/maintenance'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Leaves the route's `maxDuration` room for a step started at the deadline: a fold batch, or a
 * backfill transaction whose largest payer-period key takes seconds.
 */
const USAGE_ROLLUP_PASS_BUDGET_MS = 40_000

/**
 * Folds the usage cost change log into daily totals and backfills the rollup, in the request.
 * Overlapping passes skip the fold or backfill the other holds.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'Usage cost rollup')
  if (authError) return authError

  const parsed = await parseRequest(usageRollupMaintenanceContract, request, {})
  if (!parsed.success) return parsed.response

  const result = await runUsageRollupMaintenance(USAGE_ROLLUP_PASS_BUDGET_MS)
  const body: UsageRollupMaintenanceResponse = { success: true, ...result }
  return NextResponse.json(body)
})
