import { type NextRequest, NextResponse } from 'next/server'
import { sweepAssistantAccessSyncsContract } from '@/lib/api/contracts/assistant-sources-cron'
import { parseRequest } from '@/lib/api/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { sweepAccessSyncs } from '@/lib/mothership/sources/dispatch'

/** Enough to withdraw accounts and hand a full sweep of due ones to the workers. */
export const maxDuration = 300

export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'Assistant access synchronization')
  if (authError) return authError
  const parsed = await parseRequest(sweepAssistantAccessSyncsContract, request, {})
  if (!parsed.success) return parsed.response
  return NextResponse.json(await sweepAccessSyncs())
})
