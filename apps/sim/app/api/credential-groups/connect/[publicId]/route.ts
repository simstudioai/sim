import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { confirmCredentialGroupConnectContract } from '@/lib/api/contracts/credential-groups'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { isSameOrigin } from '@/lib/core/utils/validation'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { startCredentialGroupConnect } from '@/lib/credential-groups/application/connect-target'
import {
  buildCredentialGroupConnectHandoffPath,
  buildCredentialGroupConnectPath,
} from '@/lib/credential-groups/connect-url'
import {
  enforcePublicCredentialGroupIpRateLimit,
  isCredentialGroupConnectUserRateLimited,
} from '@/lib/credential-groups/rate-limit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function seeOther(location: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  })
}

/**
 * Whether the POST came from a page on this origin. The browser sets `Sec-Fetch-Site` and
 * `Origin` and page script cannot forge either, so a cross-site form or a `same-site` sibling
 * subdomain cannot enroll the signed-in person. A client that sends neither is refused.
 */
function isSameOriginPost(request: NextRequest): boolean {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite) return fetchSite === 'same-origin'
  const origin = request.headers.get('origin')
  return origin !== null && isSameOrigin(origin)
}

/**
 * The connect page's "Connect" button for an organization member with no enrollment: enrolls
 * them and continues to the focused enrollment page. Any other outcome goes back to the connect
 * page, which explains it, so this route never renders a state of its own.
 */
export const POST = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ publicId: string }> }) => {
    if (!isSameOriginPost(request))
      return NextResponse.json(
        { error: 'Cross-site request refused' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      )
    const limited = await enforcePublicCredentialGroupIpRateLimit(request, 'connect-confirm')
    if (limited) return limited

    const parsed = await parseRequest(confirmCredentialGroupConnectContract, request, context)
    if (!parsed.success) return parsed.response
    const { publicId } = parsed.data.params
    const { provider, optionId, return: returnValue } = parsed.data.query
    const connectPath = buildCredentialGroupConnectPath({
      publicId,
      provider,
      optionId,
      returnValue,
    })

    const session = await getSession()
    if (!session?.user?.emailVerified) return seeOther(connectPath)
    if (await isCredentialGroupConnectUserRateLimited(session.user.id)) return seeOther(connectPath)

    const target = await startCredentialGroupConnect.execute({
      principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
      input: {
        publicId,
        provider,
        ...(optionId ? { optionId } : {}),
        ...(returnValue ? { returnUrl: returnValue } : {}),
        confirmSelfEnrollment: true,
      },
      request,
    })
    return seeOther(
      target.kind === 'ready' ? buildCredentialGroupConnectHandoffPath(target) : connectPath
    )
  }
)
