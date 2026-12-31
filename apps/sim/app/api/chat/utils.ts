import type { NextRequest, NextResponse } from 'next/server'
import {
  type DeploymentAuthResource,
  setDeploymentAuthCookie,
} from '@/lib/core/security/deployment'
import { validateDeploymentAuth } from '@/lib/core/security/deployment-auth'
import type {
  DeploymentAuthBody,
  DeploymentAuthResult,
} from '@/lib/core/security/deployment-credentials'

export async function setChatAuthCookie(
  response: NextResponse,
  deployment: DeploymentAuthResource,
  verifiedEmail?: string
): Promise<void> {
  await setDeploymentAuthCookie({
    response,
    cookiePrefix: 'chat',
    resource: deployment,
    verifiedEmail,
  })
}

/**
 * Validates auth for a deployed chat. Thin wrapper over the shared
 * {@link validateDeploymentAuth} with the `'chat'` cookie/rate-limit namespace.
 */
export async function validateChatAuth(
  requestId: string,
  deployment: DeploymentAuthResource,
  request: NextRequest,
  parsedBody?: DeploymentAuthBody
): Promise<DeploymentAuthResult> {
  return validateDeploymentAuth(requestId, deployment, request, parsedBody, 'chat')
}
