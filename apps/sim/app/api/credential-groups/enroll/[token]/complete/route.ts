import type { NextRequest } from 'next/server'
import { completeCredentialGroupEnrollmentContract } from '@/lib/api/contracts/credential-groups'
import { parseRequest } from '@/lib/api/server'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { authenticateCredentialGroupEnrollment } from '@/lib/credential-groups/application/enrollment-auth'
import { completePublicCredentialGroupEnrollment } from '@/lib/credential-groups/application/public-enrollment'
import { CredentialGroupLinkFocusError } from '@/lib/credential-groups/provider-adapter'
import { enforcePublicCredentialGroupIpRateLimit } from '@/lib/credential-groups/rate-limit'
import {
  createCredentialGroupCompletionRedirect,
  createCredentialGroupEnrollmentRedirect,
} from '@/app/api/credential-groups/enrollment-redirect'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export const POST = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ token: string }> }) => {
    const limited = await enforcePublicCredentialGroupIpRateLimit(request, 'complete')
    if (limited) return limited

    const parsed = await parseRequest(completeCredentialGroupEnrollmentContract, request, context)
    if (!parsed.success) return parsed.response
    const { token } = parsed.data.params
    const { return: returnUrl } = parsed.data.query
    const backToEnrollment = (oauth: 'unavailable' | 'other_option') =>
      createCredentialGroupEnrollmentRedirect(token, {
        oauth,
        ...(returnUrl ? { return: returnUrl } : {}),
      })
    const principal = await authenticateCredentialGroupEnrollment(token)
    if (!principal) return backToEnrollment('unavailable')
    const completion = await completePublicCredentialGroupEnrollment
      .execute({ principal, input: returnUrl ? { returnUrl } : {}, request })
      .catch((error: unknown) => {
        if (error instanceof CredentialGroupLinkFocusError) return 'focused' as const
        if (asOrchestrationError(error)?.code === 'not_found') return null
        throw error
      })
    if (completion === 'focused') return backToEnrollment('other_option')
    if (!completion || completion.completed === null) return backToEnrollment('unavailable')
    return createCredentialGroupCompletionRedirect(
      undefined,
      undefined,
      undefined,
      completion.completionReturnId
    )
  }
)
