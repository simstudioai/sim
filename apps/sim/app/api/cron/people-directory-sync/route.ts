import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { sweepPeopleDirectoriesContract } from '@/lib/api/contracts/people-sync-cron'
import { parseRequest } from '@/lib/api/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { refreshDueSlackIdentities } from '@/lib/people/slack-identities'
import { syncDueDirectories } from '@/lib/people/sync/runner'

export const maxDuration = 300

const logger = createLogger('PeopleDirectorySyncCron')

/**
 * Syncs due directories and refreshes due Slack identities, each on its own: either sweep's
 * failure is logged and named in `failed`, and the other's result is still reported. Only a
 * directory sweep that failed fails the invocation, since a Slack refresh retries on its own.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'People directory synchronization')
  if (authError) return authError
  const parsed = await parseRequest(sweepPeopleDirectoriesContract, request, {})
  if (!parsed.success) return parsed.response
  const [directories, slack] = await Promise.allSettled([
    syncDueDirectories(),
    refreshDueSlackIdentities(),
  ])
  if (directories.status === 'rejected')
    logger.error('People directory sweep failed', { error: directories.reason })
  if (slack.status === 'rejected')
    logger.error('Slack identity sweep failed', { error: slack.reason })
  const failed = [
    ...(directories.status === 'rejected' ? (['directories'] as const) : []),
    ...(slack.status === 'rejected' ? (['slackIdentities'] as const) : []),
  ]
  return NextResponse.json(
    {
      attempted: directories.status === 'fulfilled' ? directories.value.attempted : 0,
      slackIdentitiesRefreshed: slack.status === 'fulfilled' ? slack.value.refreshed : 0,
      ...(failed.length ? { failed } : {}),
    },
    { status: directories.status === 'rejected' ? 500 : 200 }
  )
})
