import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { credentialGroup } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { recordProjectedUseCaseAuditEntries } from '@/lib/core/application/authorized-workspace-use-case'
import { assertOperationPrincipal, type OperationUseCase } from '@/lib/core/application/operation'
import { requireOrganizationMembership } from '@/lib/core/application/organization-authorization'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  type ResourceScope,
  resourceScopeFromOwner,
  sameResourceScope,
} from '@/lib/core/resource-scope'
import { credentialGroupOperations } from '@/lib/credential-groups/application/operations'
import { requireOrganizationAccountsSetup } from '@/lib/credential-groups/organization-setup'
import { credentialGroupScopePolicyVersion } from '@/lib/credential-groups/provider-adapter'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import {
  consumeSlackManagedUsersAttempt,
  createSlackManagedUsersAttempt,
  exchangeAndConfigureSlackManagedUsers,
  loadSlackManagedUsersAttempt,
} from '@/lib/credential-groups/slack-managed-users'

/** Authorizes an organization's Slack setup for one of its own credential groups. */
async function authorizeSlackConfiguration(
  principal: Principal,
  operation:
    | typeof credentialGroupOperations.startSlackConfiguration
    | typeof credentialGroupOperations.completeSlackConfiguration,
  organizationId: string,
  credentialGroupId: string
) {
  assertOperationPrincipal(principal, operation)
  const [group] = await db
    .select({
      workspaceId: credentialGroup.workspaceId,
      organizationId: credentialGroup.organizationId,
    })
    .from(credentialGroup)
    .where(eq(credentialGroup.id, credentialGroupId))
    .limit(1)
  const scope: ResourceScope = { kind: 'organization', organizationId }
  if (!group || !sameResourceScope(resourceScopeFromOwner(group), scope)) {
    throw new OrchestrationError('not_found', 'Credential group not found')
  }
  await requireOrganizationMembership(
    principal,
    organizationId,
    operation.minimumRole,
    operation.capability
  )
  if (!(await isScopedCredentialGroupsAvailable(scope))) {
    throw new OrchestrationError('not_found', 'Credential Groups are not available')
  }
  await requireOrganizationAccountsSetup(organizationId, credentialGroupId)
}

export interface StartSlackCredentialGroupConfigurationInput {
  organizationId: string
  credentialGroupId: string
  appId?: string
  teamId?: string
}

export const startSlackCredentialGroupConfiguration: OperationUseCase<
  typeof credentialGroupOperations.startSlackConfiguration,
  StartSlackCredentialGroupConfigurationInput,
  Awaited<ReturnType<typeof createSlackManagedUsersAttempt>>
> = {
  operation: credentialGroupOperations.startSlackConfiguration,
  async execute({ principal, input }) {
    assertOperationPrincipal(principal, credentialGroupOperations.startSlackConfiguration)
    const { organizationId, credentialGroupId } = input
    await authorizeSlackConfiguration(
      principal,
      credentialGroupOperations.startSlackConfiguration,
      organizationId,
      credentialGroupId
    )
    return withResourceOutboundScope({ organizationId }, () =>
      createSlackManagedUsersAttempt({
        organizationId,
        userId: principal.userId,
        credentialGroupId,
        appId: input.appId,
        teamId: input.teamId,
      })
    )
  },
}

interface SlackCredentialGroupConfigurationCallbackInput {
  state: string
  code?: string
  providerError?: string
}

type SlackConfigurationResult =
  | { ok: false; reason: 'provider_error' }
  | {
      ok: true
      reason: 'authorized'
      result: Awaited<ReturnType<typeof exchangeAndConfigureSlackManagedUsers>>
    }

export const completeSlackCredentialGroupConfiguration: OperationUseCase<
  typeof credentialGroupOperations.completeSlackConfiguration,
  SlackCredentialGroupConfigurationCallbackInput,
  SlackConfigurationResult
> = {
  operation: credentialGroupOperations.completeSlackConfiguration,
  async execute({ principal, input, request }) {
    assertOperationPrincipal(principal, credentialGroupOperations.completeSlackConfiguration)
    const pending = await loadSlackManagedUsersAttempt(input.state)
    if (!pending)
      throw new OrchestrationError('validation', 'Authorization state is invalid or expired')
    if (pending.userId !== principal.userId) {
      throw new OrchestrationError(
        'forbidden',
        'Authorization must be completed by the user who started it'
      )
    }
    const { organizationId } = pending
    await authorizeSlackConfiguration(
      principal,
      credentialGroupOperations.completeSlackConfiguration,
      organizationId,
      pending.credentialGroupId
    )
    const attempt = await consumeSlackManagedUsersAttempt(input.state)
    if (
      !attempt ||
      attempt.organizationId !== organizationId ||
      attempt.userId !== pending.userId ||
      attempt.credentialGroupId !== pending.credentialGroupId ||
      attempt.credentialGroupUpdatedAt !== pending.credentialGroupUpdatedAt ||
      attempt.expectedAppId !== pending.expectedAppId ||
      attempt.expectedTeamId !== pending.expectedTeamId ||
      attempt.appRevision !== pending.appRevision ||
      attempt.searchApproval?.approved !== pending.searchApproval?.approved ||
      attempt.searchApproval?.updatedAt !== pending.searchApproval?.updatedAt ||
      attempt.installationsRevision !== pending.installationsRevision ||
      attempt.clientId !== pending.clientId ||
      attempt.redirectUri !== pending.redirectUri ||
      credentialGroupScopePolicyVersion(attempt.requiredScopes) !==
        credentialGroupScopePolicyVersion(pending.requiredScopes) ||
      attempt.createdAt !== pending.createdAt
    ) {
      throw new OrchestrationError('validation', 'Authorization state is invalid or expired')
    }
    if (input.providerError) return { ok: false as const, reason: 'provider_error' as const }
    const code = input.code
    if (!code) throw new OrchestrationError('validation', 'Authorization code is missing')
    const result = await withResourceOutboundScope({ organizationId }, () =>
      exchangeAndConfigureSlackManagedUsers({ attempt, code })
    )
    recordProjectedUseCaseAuditEntries(
      credentialGroupOperations.completeSlackConfiguration,
      undefined,
      principal,
      request,
      [
        {
          action: AuditAction.CREDENTIAL_GROUP_UPDATED,
          resourceType: AuditResourceType.CREDENTIAL_GROUP,
          resourceId: result.credentialGroupId,
          resourceName: result.credentialGroupName,
          description: 'Configured Slack for connected accounts',
          metadata: {
            organizationId,
            slackAppId: result.appId,
            slackTeamId: result.teamId,
            requiredScopes: result.requiredScopes,
          },
        },
      ],
      organizationId
    )
    return { ok: true, reason: 'authorized', result }
  },
}
