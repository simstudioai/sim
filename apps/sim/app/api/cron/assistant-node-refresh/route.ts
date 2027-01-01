import { type NextRequest, NextResponse } from 'next/server'
import { sweepAssistantNodeRefreshesContract } from '@/lib/api/contracts/assistant-sources-cron'
import { parseRequest } from '@/lib/api/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { sweepNodeRefreshes } from '@/lib/mothership/sources/dispatch'

export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'Assistant source refresh')
  if (authError) return authError
  const parsed = await parseRequest(sweepAssistantNodeRefreshesContract, request, {})
  if (!parsed.success) return parsed.response
  return NextResponse.json(await sweepNodeRefreshes())
})
