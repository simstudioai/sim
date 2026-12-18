import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  getCredentialGroupMcpOAuthContextForEnrollment,
  getCredentialGroupOAuthContextForEnrollment,
} from '@/lib/credential-groups/enrollments'
import { startCredentialGroupMcpOAuth } from '@/lib/credential-groups/mcp-oauth'
import { startCredentialGroupOAuth } from '@/lib/credential-groups/oauth'
import type { CredentialGroupConnectionIntent } from '@/lib/credential-groups/oauth-intent'
import { createViewerCredentialGroupEnrollment } from '@/lib/credential-groups/self-enrollment'

/** Starts a user-initiated connection with a scoped receipt for Search and knowledge-base enrollment. */
export async function startViewerCredentialGroupOAuth(input: {
  userId: string
  organizationId?: string
  workspaceId?: string
  credentialGroupId: string
  optionId: string
  completionId: string
  origin?: 'integrations'
  connectionIntent?: CredentialGroupConnectionIntent
  /** The email of one of the viewer's own accounts on the same sign-in, offered to the provider. */
  loginHint?: string
}): Promise<{ invitationLink: string; authorizationUrl: string }> {
  const { enrollment, invitationLink, invitationToken } =
    await createViewerCredentialGroupEnrollment(input)
  const oauth = await getCredentialGroupOAuthContextForEnrollment(
    {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      credentialGroupId: input.credentialGroupId,
      enrollmentId: enrollment.id,
      email: enrollment.email,
      userId: input.userId,
    },
    input.optionId
  )
  if (!oauth)
    throw new OrchestrationError('forbidden', 'This account connection is no longer available')
  const authorizationUrl = await startCredentialGroupOAuth(oauth, invitationToken, {
    completionRedirect: true,
    origin: input.origin ?? 'search',
    completionId: input.completionId,
    connectionIntent: input.connectionIntent,
    loginHint: input.loginHint,
  })
  return { invitationLink, authorizationUrl }
}

/** Starts one managed MCP account without turning the connection into an invitation submission. */
export async function startViewerCredentialGroupMcpOAuth(input: {
  userId: string
  organizationId: string
  credentialGroupId: string
  mcpServerId: string
  completionId: string
  origin?: 'integrations'
  connectionIntent?: CredentialGroupConnectionIntent
}): Promise<{ invitationLink: string; authorizationUrl: string }> {
  const { enrollment, invitationLink, invitationToken } =
    await createViewerCredentialGroupEnrollment(input)
  const oauth = await getCredentialGroupMcpOAuthContextForEnrollment(
    {
      organizationId: input.organizationId,
      credentialGroupId: input.credentialGroupId,
      enrollmentId: enrollment.id,
      email: enrollment.email,
      userId: input.userId,
    },
    input.mcpServerId
  )
  if (!oauth)
    throw new OrchestrationError('forbidden', 'This account connection is no longer available')
  const authorizationUrl = await startCredentialGroupMcpOAuth(oauth, invitationToken, {
    completionId: input.completionId,
    origin: input.origin,
    connectionIntent: input.connectionIntent,
  })
  return { invitationLink, authorizationUrl }
}
