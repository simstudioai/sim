import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { authorizeBambooHRContract } from '@/lib/api/contracts/oauth-connections'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import {
  inspectConfiguredOAuthClient,
  requireConfiguredOAuthClient,
} from '@/lib/core/config/env-capabilities.server'
import { isSameOrigin } from '@/lib/core/utils/validation'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getBambooHROrigin, normalizeBambooHRCompanyDomain } from '@/lib/oauth/bamboohr'
import { createBambooHROAuthState } from '@/lib/oauth/bamboohr-state'
import { getBambooHRRedirectUri } from '@/lib/oauth/bamboohr-token.server'
import { getCanonicalScopesForProvider } from '@/lib/oauth/utils'

const logger = createLogger('BambooHRAuthorize')

export const dynamic = 'force-dynamic'

/**
 * Asks for the company domain. Nothing from the request is written into the page: its script adds
 * the domain to the current URL, because the CSP's `form-action 'self'` would block a form whose
 * submission ends at BambooHR.
 */
function companyDomainPage(invalid: boolean): NextResponse {
  const error = invalid
    ? `<p class="error" role="alert">That isn't a BambooHR company domain.</p>`
    : ''
  return new NextResponse(
    `<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Connect BambooHR</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      body { display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f5f5f5; color: #1a1a1a; font-family: system-ui, sans-serif; }
      form { width: 100%; max-width: 360px; margin: 16px; padding: 32px; border: 1px solid #e0e0e0; border-radius: 12px; background: #fff; box-sizing: border-box; }
      h1 { margin: 0 0 16px; font-size: 18px; font-weight: 500; }
      label { display: block; margin-bottom: 6px; font-size: 14px; }
      input { width: 100%; padding: 10px; border: 1px solid #c4c4c4; border-radius: 8px; box-sizing: border-box; font-size: 16px; }
      p { margin: 8px 0 0; color: #666; font-size: 13px; }
      .error { color: #b3261e; }
      button { width: 100%; margin-top: 20px; padding: 10px; border: 0; border-radius: 8px; background: #1a1a1a; color: #fff; font-size: 14px; cursor: pointer; }
    </style>
  </head>
  <body>
    <form id="form">
      <h1>Connect BambooHR</h1>
      <label for="companyDomain">Company domain</label>
      <input id="companyDomain" placeholder="your-company" autocapitalize="none" autocomplete="off" spellcheck="false" required autofocus>
      ${error}
      <p>The part before .bamboohr.com in your BambooHR address.</p>
      <button type="submit">Continue</button>
    </form>
    <script>
      document.getElementById('form').addEventListener('submit', (event) => {
        event.preventDefault()
        const url = new URL(window.location.href)
        url.searchParams.set('companyDomain', document.getElementById('companyDomain').value.trim())
        window.location.assign(url)
      })
    </script>
  </body>
</html>`,
    {
      status: invalid ? 400 : 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    }
  )
}

export const GET = withRouteHandler(async (request: NextRequest) => {
  const session = await getSession()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (inspectConfiguredOAuthClient('bamboohr').state !== 'ready') {
    return NextResponse.json({ error: 'BambooHR is not configured' }, { status: 404 })
  }
  const parsed = await parseRequest(authorizeBambooHRContract, request, {})
  if (!parsed.success) return parsed.response
  const { companyDomain: typedDomain, draftId, returnUrl } = parsed.data.query

  if (!typedDomain) return companyDomainPage(false)
  const companyDomain = normalizeBambooHRCompanyDomain(typedDomain)
  if (!companyDomain) {
    logger.warn('Rejected invalid BambooHR company domain')
    return companyDomainPage(true)
  }

  const authorizeUrl = new URL('/authorize.php', getBambooHROrigin(companyDomain))
  authorizeUrl.search = new URLSearchParams({
    request: 'authorize',
    response_type: 'code',
    client_id: requireConfiguredOAuthClient('bamboohr').values.BAMBOOHR_CLIENT_ID,
    redirect_uri: getBambooHRRedirectUri(),
    scope: getCanonicalScopesForProvider('bamboohr').join(' '),
    state: createBambooHROAuthState({
      userId: session.user.id,
      companyDomain,
      draftId,
      ...(returnUrl && isSameOrigin(returnUrl) ? { returnUrl } : {}),
    }),
  }).toString()
  return NextResponse.redirect(authorizeUrl)
})
