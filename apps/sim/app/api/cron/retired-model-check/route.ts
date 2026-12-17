import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { isHosted } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { checkModelRetirements } from '@/lib/provider-models/retirement/check'

export const dynamic = 'force-dynamic'
/** Above the check's own 45-second deadline for every provider request. */
export const maxDuration = 60

const logger = createLogger('RetiredModelCheckAPI')

/**
 * Logged once per run. Hosted alerting reads its numeric fields, so the module name, message and
 * field names are a contract. `checkedModels` and `incomplete` (1 when a provider failed in
 * passing) are always present; the line's absence means the check stopped running.
 * `urgentFindings` (retired or not found: failing now), `scheduledFindings` and `blindSpots` are
 * present when nonzero, and as 0 only when every provider was read, since a clean run's zeros are
 * what clear a raised alert.
 */
const RETIRED_MODEL_CHECK_SUMMARY = 'Retired model check finished'

/**
 * Daily check of the model catalog against what each provider Sim runs hosted models on still
 * serves. Answers 200 with the report and logs its `alert` (subject and message naming each model,
 * the reason and the catalog change) when a model needs a change or a provider cannot be read.
 * Sim Cloud only: elsewhere no hosted model runs on Sim's keys. Cron-authenticated.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'retired model check')
  if (authError) return authError

  if (!isHosted) {
    return NextResponse.json({
      success: true,
      status: 'skip',
      message: 'Hosted models run only on Sim Cloud – skipped',
    })
  }

  try {
    const report = await checkModelRetirements()
    if (report.alert) logger.warn('Retired model check alert', { alert: report.alert })
    const urgentFindings = report.findings.filter((finding) => finding.urgent).length
    const scheduledFindings = report.findings.length - urgentFindings
    const blindSpots = report.unread.filter((source) => source.lasting).length
    // A source that failed in passing may hide a finding, so a run with one reports no zeros
    // that would clear an alert nobody has fixed.
    const complete = !report.unread.some((source) => !source.lasting)
    const counted = (count: number) => count > 0 || complete
    logger.info(RETIRED_MODEL_CHECK_SUMMARY, {
      checkedModels: report.checkedModels,
      incomplete: complete ? 0 : 1,
      ...(counted(urgentFindings) ? { urgentFindings } : {}),
      ...(counted(scheduledFindings) ? { scheduledFindings } : {}),
      ...(counted(blindSpots) ? { blindSpots } : {}),
      unread: report.unread.length,
    })
    return NextResponse.json({ success: true, ...report })
  } catch (error) {
    logger.error('Retired model check failed', { error })
    return NextResponse.json({ error: 'Retired model check failed' }, { status: 500 })
  }
})
