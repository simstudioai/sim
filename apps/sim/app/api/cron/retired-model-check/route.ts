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
 * Logged once per run, with `findings` and `blindSpots` as numbers (0 on a clean run). Hosted
 * alerting reads these two fields from this line, so the module name, message and field names
 * are a contract: a clean run's zeros are what clear a raised alert.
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
    if (report.alert) logger.warn('Retired model check alert', { ...report.alert })
    logger.info(RETIRED_MODEL_CHECK_SUMMARY, {
      checkedModels: report.checkedModels,
      findings: report.findings.length,
      blindSpots: report.unread.filter((source) => source.lasting).length,
      unread: report.unread.length,
    })
    return NextResponse.json({ success: true, ...report })
  } catch (error) {
    logger.error('Retired model check failed', { error })
    return NextResponse.json({ error: 'Retired model check failed' }, { status: 500 })
  }
})
