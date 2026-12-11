import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { bambooHRCallbackContract } from '@/lib/api/contracts/oauth-connections'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { isSameOrigin } from '@/lib/core/utils/validation'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { completeBambooHRConnection } from '@/lib/credentials/application/complete-bamboohr-connection'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { parseBambooHROAuthState } from '@/lib/oauth/bamboohr-state'

const logger = createLogger('BambooHRCallback')

export const dynamic = 'force-dynamic'

export const GET = withRouteHandler(async (request: NextRequest) => {
  let returnUrl = new URL(APP_ENTRY_PATH, getBaseUrl())
  const redirectWithError = (code: string) => {
    returnUrl.searchParams.set('error', code)
    return NextResponse.redirect(returnUrl)
  }

  const session = await getSession()
  if (!session?.user?.id || !session.session?.id) return redirectWithError('unauthorized')
  const parsed = await parseRequest(bambooHRCallbackContract, request, {})
  if (!parsed.success) return parsed.response
  const { code, error: denial, state: rawState } = parsed.data.query

  try {
    const state = parseBambooHROAuthState({ state: rawState, userId: session.user.id })
    if (state.returnUrl && isSameOrigin(state.returnUrl)) returnUrl = new URL(state.returnUrl)
    if (denial) {
      logger.warn('BambooHR authorization was not completed')
      return redirectWithError('bamboohr_access_denied')
    }
    if (!code) throw new Error('BambooHR callback is missing its authorization code')

    await completeBambooHRConnection({
      principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
      draftId: state.draftId,
      code,
      companyDomain: state.companyDomain,
      signal: request.signal,
    })
    return NextResponse.redirect(returnUrl)
  } catch (error) {
    logger.error('BambooHR OAuth callback failed', { error: getErrorMessage(error) })
    return redirectWithError('bamboohr_callback_error')
  }
})
