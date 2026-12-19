import { type NextRequest, NextResponse } from 'next/server'
import { generateCopilotApiKeyContract } from '@/lib/api/contracts'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { CopilotApiKeyError } from '@/lib/mothership/server/api-keys'
import { generateCopilotApiKeyForSession } from '@/lib/mothership/server/session-api-keys'

export const POST = withRouteHandler(async (req: NextRequest) => {
  const session = await getSession()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const parsed = await parseRequest(generateCopilotApiKeyContract, req, {})
  if (!parsed.success) return parsed.response

  try {
    const key = await generateCopilotApiKeyForSession(
      { userId: session.user.id, sessionId: session.session.id },
      parsed.data.body.name
    )
    if (!key) {
      return NextResponse.json(
        { error: 'Your session ended. Sign in again to create an API key.' },
        { status: 401 }
      )
    }
    return NextResponse.json({ success: true, key }, { status: 201 })
  } catch (error) {
    const status = error instanceof CopilotApiKeyError ? error.upstreamStatus : undefined
    return NextResponse.json(
      { error: 'Failed to generate copilot API key' },
      { status: status ?? 500 }
    )
  }
})
