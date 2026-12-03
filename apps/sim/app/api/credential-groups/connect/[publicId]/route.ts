import type { NextRequest } from 'next/server'
import { startCredentialGroupConnectContract } from '@/lib/api/contracts/credential-groups'
import { parseRequest } from '@/lib/api/server'
import { isSameOriginSessionRequest } from '@/lib/core/security/same-origin'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { startCredentialGroupConnect } from '@/lib/credential-groups/application/connect-target'
import { resolveCredentialGroupConnectSession } from '@/lib/credential-groups/connect-session'
import {
  buildCredentialGroupConnectOAuthStartPath,
  buildCredentialGroupConnectPath,
} from '@/lib/credential-groups/connect-url'
import { createNoStoreRedirect } from '@/app/api/credential-groups/enrollment-redirect'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * The connect page's Connect button. Enrolls or binds the person and mints their focused link in
 * one transaction, then goes straight to the provider's OAuth start for that option. Anything
 * else goes back to the connect page (a refusal it explains itself, or `error` for a limit or an
 * outage), so this route never renders a state of its own.
 */
export const POST = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ publicId: string }> }) => {
    const parsed = await parseRequest(startCredentialGroupConnectContract, request, context)
    if (!parsed.success) return parsed.response
    const { publicId } = parsed.data.params
    const { provider, optionId, for: requestHandle, return: returnTo } = parsed.data.query
    const backToConnect = (error?: 'rate_limited' | 'try_again') => {
      const path = buildCredentialGroupConnectPath({
        publicId,
        provider,
        optionId,
        requestHandle,
        returnTo,
      })
      return createNoStoreRedirect(error ? `${path}&error=${error}` : path, 303)
    }
    if (!isSameOriginSessionRequest(request)) return backToConnect()

    const session = await resolveCredentialGroupConnectSession()
    if (session.kind === 'rate_limited' || session.kind === 'try_again')
      return backToConnect(session.kind)
    if (session.kind !== 'signed_in') return backToConnect()

    const started = await startCredentialGroupConnect.execute({
      principal: session.principal,
      input: {
        publicId,
        provider,
        ...(optionId ? { optionId } : {}),
        ...(requestHandle ? { requestHandle } : {}),
      },
      request,
    })
    if (started.kind !== 'started') return backToConnect()
    return createNoStoreRedirect(
      buildCredentialGroupConnectOAuthStartPath({ ...started, returnTo }),
      303
    )
  }
)
