import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { NextRequest } from 'next/server'
import { startCredentialGroupMcpOAuthContract } from '@/lib/api/contracts/credential-groups'
import { parseRequest } from '@/lib/api/server'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { authenticateCredentialGroupEnrollment } from '@/lib/credential-groups/application/enrollment-auth'
import { startPublicCredentialGroupMcpOAuth } from '@/lib/credential-groups/application/public-enrollment'
import { isCredentialGroupLinkFocusError } from '@/lib/credential-groups/links'
import {
  enforceCredentialGroupEnrollmentOAuthRateLimit,
  enforcePublicCredentialGroupOAuthStartIpRateLimit,
} from '@/lib/credential-groups/rate-limit'
import { makeTimedStep } from '@/lib/mcp/oauth'
import {
  type CredentialGroupEnrollmentStartRefusal,
  createCredentialGroupEnrollmentRedirect,
  createNoStoreRedirect,
} from '@/app/api/credential-groups/enrollment-redirect'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const logger = createLogger('CredentialGroupMcpOAuthStartAPI')
const timedStep = makeTimedStep(logger)
const MANAGED_MCP_OAUTH_START_TIMEOUT_MS = 26_000

export const GET = withRouteHandler(
  async (
    request: NextRequest,
    context: { params: Promise<{ token: string; mcpServerId: string }> }
  ) => {
    const parsed = await parseRequest(startCredentialGroupMcpOAuthContract, request, context)
    if (!parsed.success) return parsed.response
    const { token, mcpServerId } = parsed.data.params
    const { origin, return: returnTo } = parsed.data.query
    // Passed back as given, like the OAuth start route, so the enrollment page keeps its focus.
    const focus: Record<string, string> = {
      ...(origin ? { origin } : {}),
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
      const { authorizationUrl } = await timedStep(
        'startPublicCredentialGroupMcpOAuth',
        MANAGED_MCP_OAUTH_START_TIMEOUT_MS,
        () =>
          startPublicCredentialGroupMcpOAuth.execute({
            principal,
            input: { invitationToken: token, mcpServerId },
            request,
          })
      )
      return createNoStoreRedirect(authorizationUrl)
    } catch (error) {
      if (isCredentialGroupLinkFocusError(error)) return backToEnrollment('other_option')
      logger.error('Failed to start managed MCP OAuth authorization', {
        error: getErrorMessage(error),
      })
      return backToEnrollment('unavailable')
    }
  }
)
