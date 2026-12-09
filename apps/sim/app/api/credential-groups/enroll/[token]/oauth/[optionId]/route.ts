import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { NextRequest } from 'next/server'
import { startCredentialGroupOAuthContract } from '@/lib/api/contracts/credential-groups'
import { parseRequest } from '@/lib/api/server'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { authenticateCredentialGroupEnrollment } from '@/lib/credential-groups/application/enrollment-auth'
import { startPublicCredentialGroupOAuth } from '@/lib/credential-groups/application/public-enrollment'
import { isCredentialGroupLinkFocusError } from '@/lib/credential-groups/links'
import { CredentialGroupOAuthError } from '@/lib/credential-groups/provider-adapter'
import {
  enforceCredentialGroupEnrollmentOAuthRateLimit,
  enforcePublicCredentialGroupOAuthStartIpRateLimit,
} from '@/lib/credential-groups/rate-limit'
import {
  type CredentialGroupEnrollmentStartRefusal,
  createCredentialGroupEnrollmentRedirect,
  createNoStoreRedirect,
} from '@/app/api/credential-groups/enrollment-redirect'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const logger = createLogger('CredentialGroupOAuthStartAPI')

export const GET = withRouteHandler(
  async (
    request: NextRequest,
    context: { params: Promise<{ token: string; optionId: string }> }
  ) => {
    const parsed = await parseRequest(startCredentialGroupOAuthContract, request, context)
    if (!parsed.success) return parsed.response
    const { token, optionId } = parsed.data.params
    const { origin, return: returnTo } = parsed.data.query
    const focus: Record<string, string> = {
      ...(origin ? { optionId, origin } : {}),
      ...(returnTo ? { return: returnTo } : {}),
    }
    const backToEnrollment = (oauth: CredentialGroupEnrollmentStartRefusal) =>
      createCredentialGroupEnrollmentRedirect(token, { ...focus, oauth })
    const principal = await authenticateCredentialGroupEnrollment(token)
    if (!principal) {
      const limited = await enforcePublicCredentialGroupOAuthStartIpRateLimit(request)
      return backToEnrollment(limited ? 'rate_limited' : 'unavailable')
    }

    const enrollmentLimited = await enforceCredentialGroupEnrollmentOAuthRateLimit(
      principal.enrollmentId
    )
    if (enrollmentLimited) return backToEnrollment('rate_limited')

    try {
      const { authorizationUrl } = await startPublicCredentialGroupOAuth.execute({
        principal,
        input: {
          invitationToken: token,
          optionId,
          ...(origin ? { origin } : {}),
          ...(returnTo ? { returnTo } : {}),
        },
        request,
      })
      return createNoStoreRedirect(authorizationUrl)
    } catch (error) {
      if (isCredentialGroupLinkFocusError(error)) return backToEnrollment('other_option')
      logger.error('Failed to start managed OAuth authorization', {
        error: getErrorMessage(error),
      })
      return backToEnrollment(
        error instanceof CredentialGroupOAuthError && error.statusCode === 409
          ? 'configuration_changed'
          : 'unavailable'
      )
    }
  }
)
