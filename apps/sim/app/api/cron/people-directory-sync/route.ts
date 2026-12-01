import { type NextRequest, NextResponse } from 'next/server'
import { sweepPeopleDirectoriesContract } from '@/lib/api/contracts/people-sync-cron'
import { parseRequest } from '@/lib/api/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { refreshDueSlackIdentities } from '@/lib/people/slack-identities'
import { syncDueDirectories } from '@/lib/people/sync/runner'

export const maxDuration = 300

export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'People directory synchronization')
  if (authError) return authError
  const parsed = await parseRequest(sweepPeopleDirectoriesContract, request, {})
  if (!parsed.success) return parsed.response
  const [directories, slack] = await Promise.allSettled([
    syncDueDirectories(),
    refreshDueSlackIdentities(),
  ])
  if (directories.status === 'rejected') throw directories.reason
  if (slack.status === 'rejected') throw slack.reason
  return NextResponse.json({
    ...directories.value,
    slackIdentitiesRefreshed: slack.value.refreshed,
  })
})
