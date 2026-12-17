import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { isHosted } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { checkModelRetirements } from '@/lib/provider-models/retirement'

export const dynamic = 'force-dynamic'
/** Above the check's own 45-second deadline for every provider request. */
export const maxDuration = 60

const logger = createLogger('RetiredModelCheckAPI')

/**
 * Logged once per run. Hosted alerting reads its numeric fields, so the module name, message and
 * field names are a contract. `checkedModels` and `incomplete` (1 when a provider failed in
 * passing) are always present; the line's absence means the check stopped running. The counts
 * are present when nonzero, and as 0 only when nothing could be hiding one, since a run's zeros
 * are what clear a raised alert: `urgentFindings` (retired or not found: failing now) and
 * `scheduledFindings` only when every source was read, `blindSpots` when none failed in passing.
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
    // Any unread source may hide a finding, and one that failed in passing may hide a blind spot,
    // so a 0 that would clear an alert nobody has fixed is logged only when nothing could hide it.
    const allRead = report.unread.length === 0
    const noPassingFailure = !report.unread.some((source) => !source.lasting)
    const findingsCounted = (count: number) => count > 0 || allRead
    logger.info(RETIRED_MODEL_CHECK_SUMMARY, {
      checkedModels: report.checkedModels,
      incomplete: noPassingFailure ? 0 : 1,
      ...(findingsCounted(urgentFindings) ? { urgentFindings } : {}),
      ...(findingsCounted(scheduledFindings) ? { scheduledFindings } : {}),
      ...(blindSpots > 0 || noPassingFailure ? { blindSpots } : {}),
      unread: report.unread.length,
    })
    return NextResponse.json({ success: true, ...report })
  } catch (error) {
    logger.error('Retired model check failed', { error })
    return NextResponse.json({ error: 'Retired model check failed' }, { status: 500 })
  }
})
