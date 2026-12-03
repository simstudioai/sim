import type { CredentialGroupEnrollmentPrincipal, Principal } from '@sim/auth/principal'
import { safeCompare } from '@sim/security/compare'
import { sha256Hex } from '@sim/security/hash'
import type { OperationUseCase } from '@/lib/core/application'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  resourceScopeFields,
  resourceScopeFromOwner,
  sameResourceScope,
} from '@/lib/core/resource-scope'
import { credentialGroupEnrollmentOperations } from '@/lib/credential-groups/application/enrollment-operations'
import { createCredentialGroupCompletionReturn } from '@/lib/credential-groups/completion-return'
import {
  bindCredentialGroupEnrollmentUser,
  completeAuthorizedCredentialGroupEnrollment,
  getAuthorizedCredentialGroupMcpOAuthContext,
  getAuthorizedCredentialGroupOAuthContext,
  getAuthorizedPublicCredentialGroupEnrollment,
  getCredentialGroupMcpOAuthContextForEnrollment,
  getCredentialGroupOAuthContextForEnrollment,
  type PublicCredentialGroupEnrollmentIdentity,
} from '@/lib/credential-groups/enrollments'
import {
  CredentialGroupLinkFocusError,
  getCredentialGroupEnrollmentLinkOptionId,
} from '@/lib/credential-groups/links'
import {
  completeCredentialGroupMcpOAuth,
  startCredentialGroupMcpOAuth,
} from '@/lib/credential-groups/mcp-oauth'
import type { CredentialGroupMcpOAuthAttempt } from '@/lib/credential-groups/mcp-oauth-state'
import {
  completeCredentialGroupOAuth,
  startCredentialGroupOAuth,
} from '@/lib/credential-groups/oauth'
import type { CredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import { CredentialGroupInvitationUnavailableError } from '@/lib/credential-groups/provider-adapter'
import { parseCredentialGroupReturnUrl } from '@/lib/credential-groups/return-url'
import { fireCredentialGroupTrigger } from '@/lib/credential-groups/trigger'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import { getOrganizationSettingsAccess } from '@/lib/organizations/settings-access'

/** What an operation's input connects, for holding a focused link to its one account option. */
type EnrollmentConnectionTarget = { optionId: string } | { mcpServerId: string }

interface AuthorizedCredentialGroupEnrollmentUseCaseDefinition<O, I, C, R> {
  operation: O
  /**
   * The account this input connects, when the operation connects one. A link limited to an
   * option refuses every other option and every MCP server.
   */
  target?(input: I): EnrollmentConnectionTarget
  resolveContext(args: {
    principal: CredentialGroupEnrollmentPrincipal
    input: I
    linkOptionId: string | null
  }): Promise<C>
  execute(args: {
    principal: CredentialGroupEnrollmentPrincipal
    input: I
    context: C
    linkOptionId: string | null
  }): Promise<R>
}

function requireCredentialGroupEnrollmentPrincipal(
  principal: Principal
): asserts principal is CredentialGroupEnrollmentPrincipal {
  if (principal.kind !== 'credential_group_enrollment' || !principal.userId?.trim()) {
    throw new OrchestrationError(
      'forbidden',
      'This operation requires a Credential Group invitation'
    )
  }
}

function requireMatchingContext(
  principal: CredentialGroupEnrollmentPrincipal,
  context: PublicCredentialGroupEnrollmentIdentity
): void {
  if (
    !sameResourceScope(resourceScopeFromOwner(context), resourceScopeFromOwner(principal)) ||
    context.credentialGroupId !== principal.credentialGroupId ||
    context.enrollmentId !== principal.enrollmentId ||
    context.email !== principal.email ||
    context.userId !== principal.userId ||
    !safeCompare(context.invitationTokenHash, principal.invitationTokenHash)
  ) {
    throw new OrchestrationError('not_found', 'Invitation is invalid or expired')
  }
}

function defineAuthorizedCredentialGroupEnrollmentUseCase<
  const O extends
    (typeof credentialGroupEnrollmentOperations)[keyof typeof credentialGroupEnrollmentOperations],
  I,
  C extends PublicCredentialGroupEnrollmentIdentity,
  R,
>(
  definition: AuthorizedCredentialGroupEnrollmentUseCaseDefinition<O, I, C, R>
): OperationUseCase<O, I, R> {
  async function authorize(principal: Principal, input: I) {
    requireCredentialGroupEnrollmentPrincipal(principal)
    await bindCredentialGroupEnrollmentUser(identityFromPrincipal(principal), principal.userId)
    const linkOptionId = await getCredentialGroupEnrollmentLinkOptionId(
      principal.invitationTokenHash
    )
    const target = definition.target?.(input)
    if (linkOptionId && target && !('optionId' in target && target.optionId === linkOptionId))
      throw new CredentialGroupLinkFocusError()
    const context = await definition.resolveContext({ principal, input, linkOptionId })
    requireMatchingContext(principal, context)
    return { principal, input, context, linkOptionId }
  }

  return {
    operation: definition.operation,
    async authorize({ principal, input }) {
      await authorize(principal, input)
    },
    async execute({ principal, input }) {
      const authorized = await authorize(principal, input)
      return withResourceOutboundScope(authorized.context, () => definition.execute(authorized))
    },
  }
}

function identityFromPrincipal(
  principal: CredentialGroupEnrollmentPrincipal
): PublicCredentialGroupEnrollmentIdentity {
  return {
    ...resourceScopeFields(resourceScopeFromOwner(principal)),
    credentialGroupId: principal.credentialGroupId,
    enrollmentId: principal.enrollmentId,
    email: principal.email,
    invitationTokenHash: principal.invitationTokenHash,
    userId: principal.userId,
  }
}

function requireInvitationToken(
  principal: CredentialGroupEnrollmentPrincipal,
  invitationToken: string
): void {
  if (!safeCompare(sha256Hex(invitationToken), principal.invitationTokenHash)) {
    throw new OrchestrationError('not_found', 'Invitation is invalid or expired')
  }
}

interface PublicEnrollmentContext extends PublicCredentialGroupEnrollmentIdentity {
  enrollment: NonNullable<Awaited<ReturnType<typeof getAuthorizedPublicCredentialGroupEnrollment>>>
}

async function resolvePublicEnrollmentContext(
  principal: CredentialGroupEnrollmentPrincipal,
  optionId?: string
): Promise<PublicEnrollmentContext> {
  const identity = identityFromPrincipal(principal)
  const enrollment = await getAuthorizedPublicCredentialGroupEnrollment(
    identity,
    optionId === undefined ? undefined : { optionId }
  )
  if (!enrollment) throw new OrchestrationError('not_found', 'Invitation is invalid or expired')
  return { ...identity, enrollment }
}

export const readPublicCredentialGroupEnrollment = defineAuthorizedCredentialGroupEnrollmentUseCase(
  {
    operation: credentialGroupEnrollmentOperations.read,
    /** A focused link only ever shows its one option, whatever the page asked for. */
    resolveContext: ({
      principal,
      input,
      linkOptionId,
    }: {
      principal: CredentialGroupEnrollmentPrincipal
      input: { optionId?: string }
      linkOptionId: string | null
    }) => resolvePublicEnrollmentContext(principal, linkOptionId ?? input.optionId),
    async execute({ context, principal, linkOptionId }) {
      const canSearch =
        !context.organizationId ||
        ((await getOrganizationSettingsAccess(context.organizationId, principal.userId)).isMember &&
          (await isKnowledgeMemberAccessAvailable({ organizationId: context.organizationId })))
      return { enrollment: context.enrollment, canSearch, focusOptionId: linkOptionId }
    },
  }
)

interface CompletePublicCredentialGroupEnrollmentInput {
  /** Raw `return` query value; kept for the completion page only when it is an allowed Slack destination. */
  returnUrl?: string
}

export const completePublicCredentialGroupEnrollment =
  defineAuthorizedCredentialGroupEnrollmentUseCase({
    operation: credentialGroupEnrollmentOperations.complete,
    resolveContext: ({
      principal,
    }: {
      principal: CredentialGroupEnrollmentPrincipal
      input: CompletePublicCredentialGroupEnrollmentInput
    }) => resolvePublicEnrollmentContext(principal),
    /** A focused link completes itself when its connection is saved; it has no Submit. */
    async execute({ context, principal, input, linkOptionId }) {
      if (linkOptionId) throw new CredentialGroupLinkFocusError()
      const completed = await completeEnrollment(context, context.enrollment.credentialGroupName)
      const completionReturnId = completed
        ? await createCredentialGroupCompletionReturn({
            userId: principal.userId,
            returnUrl: input.returnUrl,
          })
        : undefined
      return { completed, ...(completionReturnId ? { completionReturnId } : {}) }
    },
  })

/**
 * Marks the enrollment submitted and, the first time only, tells the organization's workflows.
 * Shared by the Submit button and by a focused link, whose saved connection is the submission.
 */
async function completeEnrollment(
  identity: PublicCredentialGroupEnrollmentIdentity,
  credentialGroupName: string
): Promise<true | null> {
  const completion = await completeAuthorizedCredentialGroupEnrollment(identity)
  if (completion?.transitioned && identity.organizationId) {
    await fireCredentialGroupTrigger({
      event: 'form_submitted',
      organizationId: identity.organizationId,
      credentialGroupId: identity.credentialGroupId,
      credentialGroupName,
      enrollmentId: identity.enrollmentId,
      email: identity.email,
      enrollmentStatus: 'completed',
    })
  }
  return completion?.completed ?? null
}

interface PublicCredentialGroupOAuthInput {
  invitationToken: string
  optionId: string
  returnTo?: 'search' | 'accounts' | 'connect'
  /** Raw `return` query value; kept only when it is an allowed Slack destination. */
  returnUrl?: string
}

interface PublicCredentialGroupOAuthContext extends PublicCredentialGroupEnrollmentIdentity {
  oauth: NonNullable<Awaited<ReturnType<typeof getAuthorizedCredentialGroupOAuthContext>>>
}

async function resolvePublicOAuthContext(
  principal: CredentialGroupEnrollmentPrincipal,
  optionId: string
): Promise<PublicCredentialGroupOAuthContext> {
  const identity = identityFromPrincipal(principal)
  const oauth = await getAuthorizedCredentialGroupOAuthContext(identity, optionId)
  if (!oauth) throw new OrchestrationError('not_found', 'Invitation is invalid or expired')
  return { ...identity, oauth }
}

export const startPublicCredentialGroupOAuth = defineAuthorizedCredentialGroupEnrollmentUseCase({
  operation: credentialGroupEnrollmentOperations.startOAuth,
  target: (input) => ({ optionId: input.optionId }),
  resolveContext: ({
    principal,
    input,
  }: {
    principal: CredentialGroupEnrollmentPrincipal
    input: PublicCredentialGroupOAuthInput
  }) => resolvePublicOAuthContext(principal, input.optionId),
  async execute({ principal, input, context }) {
    requireInvitationToken(principal, input.invitationToken)
    return {
      authorizationUrl: await startCredentialGroupOAuth(context.oauth, input.invitationToken, {
        returnTo: input.returnTo,
        returnUrl: input.returnUrl
          ? parseCredentialGroupReturnUrl(input.returnUrl)?.href
          : undefined,
      }),
    }
  },
})

interface CompletePublicCredentialGroupOAuthInput {
  attempt: CredentialGroupOAuthAttempt
  code: string
}

function identityForOAuthAttempt(
  principal: CredentialGroupEnrollmentPrincipal,
  attempt: Pick<
    CredentialGroupOAuthAttempt,
    | 'workspaceId'
    | 'organizationId'
    | 'credentialGroupId'
    | 'enrollmentId'
    | 'email'
    | 'invitationToken'
    | 'userId'
  >
): PublicCredentialGroupEnrollmentIdentity {
  requireInvitationToken(principal, attempt.invitationToken)
  if (
    !sameResourceScope(resourceScopeFromOwner(attempt), resourceScopeFromOwner(principal)) ||
    attempt.email !== principal.email ||
    attempt.credentialGroupId !== principal.credentialGroupId ||
    attempt.enrollmentId !== principal.enrollmentId ||
    attempt.userId !== principal.userId
  ) {
    throw new OrchestrationError('not_found', 'Authorization state does not match this enrollment')
  }
  return identityFromPrincipal(principal)
}

async function resolveOAuthAttemptContext(
  principal: CredentialGroupEnrollmentPrincipal,
  attempt: CredentialGroupOAuthAttempt
): Promise<PublicCredentialGroupOAuthContext> {
  const identity = identityForOAuthAttempt(principal, attempt)
  const oauth = await getCredentialGroupOAuthContextForEnrollment(identity, attempt.optionId)
  if (!oauth) throw new CredentialGroupInvitationUnavailableError()
  return { ...identity, oauth }
}

export const completePublicCredentialGroupOAuth = defineAuthorizedCredentialGroupEnrollmentUseCase({
  operation: credentialGroupEnrollmentOperations.completeOAuth,
  target: (input) => ({ optionId: input.attempt.optionId }),
  resolveContext: ({
    principal,
    input,
  }: {
    principal: CredentialGroupEnrollmentPrincipal
    input: CompletePublicCredentialGroupOAuthInput
  }) => resolveOAuthAttemptContext(principal, input.attempt),
  async execute({ principal, input, context, linkOptionId }) {
    requireInvitationToken(principal, input.attempt.invitationToken)
    const completion = await completeCredentialGroupOAuth(context.oauth, input.attempt, input.code)
    if (context.organizationId)
      await fireCredentialGroupTrigger({
        event: completion.created ? 'credential_added' : 'credential_reconnected',
        organizationId: context.organizationId,
        credentialGroupId: context.credentialGroupId,
        credentialGroupName: context.oauth.credentialGroupName,
        enrollmentId: context.enrollmentId,
        email: context.email,
        enrollmentStatus: completion.enrollmentStatus,
        credential: {
          credentialId: completion.credentialId,
          credentialGroupOptionId: completion.credentialGroupOptionId,
          provider: completion.provider,
          providerId: completion.providerId,
          displayName: completion.displayName,
        },
      })
    if (linkOptionId) await completeEnrollment(context, context.oauth.credentialGroupName)
    return { connectedOptionId: context.oauth.option.id }
  },
})

interface PublicCredentialGroupMcpOAuthInput {
  invitationToken: string
  mcpServerId: string
}

interface PublicCredentialGroupMcpOAuthContext extends PublicCredentialGroupEnrollmentIdentity {
  oauth: NonNullable<Awaited<ReturnType<typeof getAuthorizedCredentialGroupMcpOAuthContext>>>
}

async function resolvePublicMcpOAuthContext(
  principal: CredentialGroupEnrollmentPrincipal,
  mcpServerId: string
): Promise<PublicCredentialGroupMcpOAuthContext> {
  const identity = identityFromPrincipal(principal)
  const oauth = await getAuthorizedCredentialGroupMcpOAuthContext(identity, mcpServerId)
  if (!oauth) throw new OrchestrationError('not_found', 'Invitation is invalid or expired')
  return { ...identity, oauth }
}

export const startPublicCredentialGroupMcpOAuth = defineAuthorizedCredentialGroupEnrollmentUseCase({
  operation: credentialGroupEnrollmentOperations.startMcpOAuth,
  target: (input) => ({ mcpServerId: input.mcpServerId }),
  resolveContext: ({
    principal,
    input,
  }: {
    principal: CredentialGroupEnrollmentPrincipal
    input: PublicCredentialGroupMcpOAuthInput
  }) => resolvePublicMcpOAuthContext(principal, input.mcpServerId),
  async execute({ principal, input, context }) {
    requireInvitationToken(principal, input.invitationToken)
    return {
      authorizationUrl: await startCredentialGroupMcpOAuth(context.oauth, input.invitationToken),
    }
  },
})

interface CompletePublicCredentialGroupMcpOAuthInput {
  attempt: CredentialGroupMcpOAuthAttempt
  code: string
}

export const completePublicCredentialGroupMcpOAuth =
  defineAuthorizedCredentialGroupEnrollmentUseCase({
    operation: credentialGroupEnrollmentOperations.completeMcpOAuth,
    target: (input) => ({ mcpServerId: input.attempt.mcpServerId }),
    async resolveContext({
      principal,
      input,
    }: {
      principal: CredentialGroupEnrollmentPrincipal
      input: CompletePublicCredentialGroupMcpOAuthInput
    }) {
      const identity = identityForOAuthAttempt(principal, input.attempt)
      const oauth = await getCredentialGroupMcpOAuthContextForEnrollment(
        identity,
        input.attempt.mcpServerId
      )
      if (!oauth) throw new CredentialGroupInvitationUnavailableError()
      if (oauth.server.oauthConfigVersion !== input.attempt.oauthConfigVersion)
        throw new OrchestrationError('conflict', 'MCP setup changed. Start authorization again.')
      return { ...identity, oauth }
    },
    async execute({ principal, input, context }) {
      requireInvitationToken(principal, input.attempt.invitationToken)
      const completion = await completeCredentialGroupMcpOAuth(
        context.oauth,
        input.attempt.codeVerifier,
        input.code,
        input.attempt.invitationToken,
        input.attempt.configurationFingerprint,
        input.attempt.connectionIntent
      )
      if (context.organizationId)
        await fireCredentialGroupTrigger({
          event: completion.created ? 'credential_added' : 'credential_reconnected',
          organizationId: context.organizationId,
          credentialGroupId: context.credentialGroupId,
          credentialGroupName: context.oauth.credentialGroupName,
          enrollmentId: context.enrollmentId,
          email: context.email,
          enrollmentStatus: completion.enrollmentStatus,
          credential: {
            credentialId: completion.connectionId,
            credentialGroupOptionId: null,
            mcpServerId: completion.mcpServerId,
            provider: context.oauth.server.connectorId,
            providerId: context.oauth.server.connectorId,
            displayName: completion.displayName,
          },
        })
      return { connectionId: completion.connectionId, mcpServerId: completion.mcpServerId }
    },
  })
