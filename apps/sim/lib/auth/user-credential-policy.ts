import { isUserCredentialPrincipal } from '@sim/auth/principal'
import type { AuthResult } from '@/lib/auth/hybrid'
import { forbiddenErrorDetails, userCredentialRefusalError } from '@/lib/core/application'
import { loadActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

export interface UserCredentialRefusal {
  status: 403 | 404
  message: string
  details?: { code: string }
}

/**
 * {@link userCredentialRefusalError} for a `checkHybridAuth` route that never
 * reaches the workspace funnel: the refusal for a personal API key or OAuth
 * token in `workspaceId`, or `null` when it may proceed. Any other credential
 * passes. A workspace that is gone or archived answers not found, as the
 * funnel's context load does. Call it after the route's workspace role check.
 */
export async function userCredentialRefusal(
  auth: AuthResult,
  workspaceId: string
): Promise<UserCredentialRefusal | null> {
  if (!auth.principal || !isUserCredentialPrincipal(auth.principal)) return null
  const context = await loadActiveWorkspaceApplicationContext(workspaceId)
  if (!context) return { status: 404, message: 'Workspace not found' }
  const error = await userCredentialRefusalError(auth.principal, context)
  return error && { status: 403, message: error.message, details: forbiddenErrorDetails(error) }
}
