import { createLogger } from '@sim/logger'
import type { NextRequest } from 'next/server'
import {
  deploymentAuthCookieName,
  type DeploymentAuthKind,
  type DeploymentAuthResource,
} from '@/lib/core/security/deployment'
import {
  type DeploymentAuthBody,
  type DeploymentAuthResult,
  type DeploymentSession,
  validateDeploymentCredentials,
} from '@/lib/core/security/deployment-credentials'
import { getClientIp } from '@/lib/core/utils/request'

const logger = createLogger('DeploymentAuth')

/** Adapts authenticated session identity and HTTP credentials to the common deployment gate. */
export async function validateDeploymentAuth(
  requestId: string,
  resource: DeploymentAuthResource,
  request: NextRequest,
  parsedBody: DeploymentAuthBody | null | undefined,
  cookiePrefix: DeploymentAuthKind
): Promise<DeploymentAuthResult> {
  let session: DeploymentSession | undefined
  if (resource.authType === 'sso' && (request.method === 'GET' || parsedBody)) {
    try {
      const { getSession } = await import('@/lib/auth')
      const visitor = (await getSession())?.user
      if (visitor) {
        session = {
          userId: visitor.id,
          email: visitor.email,
          emailVerified: visitor.emailVerified,
        }
      }
    } catch (error) {
      logger.error('Error validating SSO:', error, { requestId })
      return { authorized: false, error: 'SSO authentication error' }
    }
  }
  return validateDeploymentCredentials(
    requestId,
    resource,
    {
      method: request.method,
      authToken: request.cookies.get(deploymentAuthCookieName(cookiePrefix, resource.id))?.value,
      clientIp: getClientIp(request),
      session,
    },
    parsedBody,
    cookiePrefix
  )
}
