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
 * Daily check of the model catalog against what each provider Sim holds a key for still serves.
 * Answers 200 with the report; when a model needs a catalog change, the report's `alert` (subject
 * and message) is what the scheduler forwards to on-call. Sim Cloud only: elsewhere no hosted
 * model runs on Sim's keys. Cron-authenticated.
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
    for (const finding of report.findings) {
      logger.warn('Catalog model is retired or retiring', { ...finding })
    }
    for (const source of report.unread) {
      if (source.lasting) logger.warn('Retired model check cannot read a provider', { ...source })
      else logger.info('Retired model check could not read a provider today', { ...source })
    }
    logger.info('Retired model check finished', {
      checkedModels: report.checkedModels,
      findings: report.findings.length,
      unread: report.unread.length,
    })
    return NextResponse.json({ success: true, ...report })
  } catch (error) {
    logger.error('Retired model check failed', { error })
    return NextResponse.json({ error: 'Retired model check failed' }, { status: 500 })
  }
})
