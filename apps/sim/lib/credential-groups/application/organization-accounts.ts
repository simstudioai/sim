import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import { credential, credentialGroup as credentialGroupTable } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import type {
  OrganizationAccountsSettings,
  StartOrganizationAccountConnectionBody,
} from '@/lib/api/contracts/organization-accounts'
import { loadAssistantIntegrationTools } from '@/lib/assistant-actions/catalog'
import type { OperationUseCase } from '@/lib/core/application/operation'
import {
  authorizeOrganizationOperation,
  type OrganizationMembershipContext,
} from '@/lib/core/application/organization-authorization'
import {
  defineOrganizationOperation,
  type OrganizationOperation,
} from '@/lib/core/application/organization-operation'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { validateUpdateCredentialGroupInput } from '@/lib/credential-groups/application/validation'
import {
  buildCredentialGroupMcpOAuthStartUrl,
  buildCredentialGroupOAuthStartUrl,
} from '@/lib/credential-groups/connect-url'
import { loadScopedAccountsCredentialListContext } from '@/lib/credential-groups/credentials'
import { CredentialGroupEnrollmentError } from '@/lib/credential-groups/enrollments'
import { ManagedMcpConnectorError } from '@/lib/credential-groups/managed-mcp-service'
import type { CredentialGroupConnectionIntent } from '@/lib/credential-groups/oauth-intent'
import { requireOrganizationAccountsSetup } from '@/lib/credential-groups/organization-setup'
import {
  listConfiguredCredentialGroupProviders,
  listConfiguredManagedMcpConnectors,
} from '@/lib/credential-groups/provider-availability'
import {
  type CredentialGroupProvider,
  credentialGroupSignIn,
  getCredentialGroupProviderId,
} from '@/lib/credential-groups/providers'
import { countNeedsReconnectByIntegration } from '@/lib/credential-groups/reconnect-counts'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { createViewerCredentialGroupEnrollment } from '@/lib/credential-groups/self-enrollment'
import {
  startViewerCredentialGroupMcpOAuth,
  startViewerCredentialGroupOAuth,
} from '@/lib/credential-groups/self-enrollment-oauth'
import {
  ensureWorkspaceAccountsGroup,
  getOrganizationAccountsGroup,
  updateCredentialGroup,
} from '@/lib/credential-groups/service'
import type {
  CredentialGroupOptionInput,
  UpdateCredentialGroupInput,
} from '@/lib/credential-groups/types'
import {
  listViewerOrganizationAccounts,
  listViewerOrganizationMcpAccounts,
} from '@/lib/credential-groups/viewer-accounts'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import { listSavedSearchCredentials } from '@/lib/sim-search/live/accounts'

export const organizationAccountOperations = {
  read: defineOrganizationOperation({
    id: 'organization_accounts.read',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
  }),
  ensure: defineOrganizationOperation({
    id: 'organization_accounts.ensure',
    contentDelivery: 'none',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
  }),
  update: defineOrganizationOperation({
    id: 'organization_accounts.update',
    contentDelivery: 'none',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
  }),
  connect: defineOrganizationOperation({
    id: 'organization_accounts.connect',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
  }),
} as const

interface OrganizationAccountsInput {
  organizationId: string
}

export function defineOrganizationAccountsUseCase<
  const O extends OrganizationOperation,
  I extends OrganizationAccountsInput,
  R,
>(definition: {
  operation: O
  execute(args: { input: I; context: OrganizationMembershipContext }): Promise<R>
  projectAudit?(
    result: NoInfer<R>
  ): { resourceId: string; resourceName: string; description: string } | null
  afterSuccess?(args: { result: NoInfer<R>; context: OrganizationMembershipContext }): Promise<void>
}): OperationUseCase<O, I, R> {
  return {
    operation: definition.operation,
    async execute({ principal, input, request }) {
      const context = await authorizeOrganizationOperation(principal, definition.operation, input)
      if (
        !(await isScopedCredentialGroupsAvailable({
          kind: 'organization',
          organizationId: context.organizationId,
        }))
      ) {
        throw new OrchestrationError('not_found', 'Connected accounts are not available')
      }
      if (definition.operation.id !== organizationAccountOperations.ensure.id) {
        const group = await loadScopedAccountsCredentialListContext({
          kind: 'organization',
          organizationId: context.organizationId,
        })
        if (group)
          await requireOrganizationAccountsSetup(context.organizationId, group.credentialGroupId)
      }
      return runWithOutboundOrganization(context.organizationId, async () => {
        const result = await definition.execute({ input, context }).catch((error: unknown) => {
          if (error instanceof ManagedMcpConnectorError)
            throw new OrchestrationError(
              error.code === 'bad_gateway' ? 'internal' : error.code,
              error.message
            )
          if (error instanceof CredentialGroupEnrollmentError)
            throw new OrchestrationError(
              error.status === 404
                ? 'not_found'
                : error.status === 409
                  ? 'conflict'
                  : error.status === 400
                    ? 'validation'
                    : 'internal',
              error.message
            )
          throw error
        })
        const audit = definition.projectAudit?.(result)
        if (audit)
          recordAudit({
            ...audit,
            actorId: context.userId,
            action: AuditAction.CREDENTIAL_GROUP_UPDATED,
            resourceType: AuditResourceType.CREDENTIAL_GROUP,
            metadata: {
              organizationId: context.organizationId,
              operation: definition.operation.id,
              actor: resolvePrincipalAuditAttribution(principal).actor,
            },
            request,
          })
        await definition.afterSuccess?.({ result, context })
        return result
      })
    },
  }
}

export const getOrganizationAccountsSettings = defineOrganizationAccountsUseCase({
  operation: organizationAccountOperations.read,
  async execute({ context }) {
    const credentialGroup = await getOrganizationAccountsGroup(context.organizationId)
    const canManage = context.role === 'owner' || context.role === 'admin'
    return {
      credentialGroup,
      ...(canManage && credentialGroup
        ? { needsReconnectCounts: await countNeedsReconnectByIntegration(credentialGroup.id) }
        : {}),
      viewerSavedAccounts: (
        await listSavedSearchCredentials(
          { kind: 'organization', organizationId: context.organizationId },
          context.userId
        )
      ).flatMap<NonNullable<OrganizationAccountsSettings['viewerSavedAccounts']>[number]>((row) =>
        row.providerId === 'jama-service-account' || row.providerId === 'flow-service-account'
          ? [
              {
                credentialId: row.id,
                displayName: row.displayName,
                providerId: row.providerId,
                status: 'active' as const,
              },
            ]
          : []
      ),
      viewerMcpAccounts: credentialGroup
        ? await listViewerOrganizationMcpAccounts({
            organizationId: context.organizationId,
            userId: context.userId,
            matching: eq(credentialGroupTable.id, credentialGroup.id),
          })
        : [],
      viewerAccounts: credentialGroup
        ? await listViewerOrganizationAccounts({
            organizationId: context.organizationId,
            userId: context.userId,
            matching: eq(credentialGroupTable.id, credentialGroup.id),
          })
        : [],
      availableProviders: listConfiguredCredentialGroupProviders(),
      assistantProviders: (await loadAssistantIntegrationTools(context)).providers,
      availableMcpConnectors: await listConfiguredManagedMcpConnectors(credentialGroup?.id, {
        kind: 'organization',
        organizationId: context.organizationId,
      }),
      canManage,
      indexingAvailable: await isKnowledgeMemberAccessAvailable({
        organizationId: context.organizationId,
      }),
    }
  },
})

export const ensureOrganizationAccounts = defineOrganizationAccountsUseCase({
  operation: organizationAccountOperations.ensure,
  async execute({
    input,
    context,
  }: {
    input: OrganizationAccountsInput & { option?: CredentialGroupOptionInput }
    context: OrganizationMembershipContext
  }) {
    if (input.option) validateUpdateCredentialGroupInput({ options: [input.option] })
    const { created, ...credentialGroup } = await ensureWorkspaceAccountsGroup(
      { kind: 'organization', organizationId: context.organizationId },
      context.userId,
      input.option
    )
    return { credentialGroup, created }
  },
  projectAudit: ({ credentialGroup, created }) =>
    created
      ? {
          resourceId: credentialGroup.id,
          resourceName: credentialGroup.name,
          description: 'Set up connected accounts',
        }
      : null,
})

export const updateOrganizationAccountsSettings = defineOrganizationAccountsUseCase({
  operation: organizationAccountOperations.update,
  async execute({
    input,
    context,
  }: {
    input: OrganizationAccountsInput & {
      credentialGroupId: string
      update: UpdateCredentialGroupInput
    }
    context: OrganizationMembershipContext
  }) {
    const credentialGroup = await updateCredentialGroup(
      { kind: 'organization', organizationId: context.organizationId },
      input.credentialGroupId,
      validateUpdateCredentialGroupInput(input.update)
    )
    if (!credentialGroup) throw new OrchestrationError('not_found', 'Connected accounts not found')
    return { credentialGroup }
  },
  projectAudit: ({ credentialGroup }) => ({
    resourceId: credentialGroup.id,
    resourceName: credentialGroup.name,
    description: 'Updated connected accounts',
  }),
})

/**
 * The email to hint for a connection: one of the viewer's own accounts in this organization, on the
 * same sign-in as `provider`. Another member's account, a workspace credential, or one on another
 * sign-in is refused, and no token moves: the provider still asks the person for consent.
 */
async function viewerLoginHint(
  context: OrganizationMembershipContext,
  provider: CredentialGroupProvider,
  credentialId: string
): Promise<string> {
  const [account] = await listViewerOrganizationAccounts({
    organizationId: context.organizationId,
    userId: context.userId,
    matching: eq(credential.id, credentialId),
  })
  if (
    !account ||
    credentialGroupSignIn(account.providerId) !==
      credentialGroupSignIn(getCredentialGroupProviderId(provider))
  )
    throw new OrchestrationError('not_found', 'This account is no longer connected')
  return account.displayName
}

export const startOrganizationAccountConnection = defineOrganizationAccountsUseCase({
  operation: organizationAccountOperations.connect,
  async execute({
    input,
    context,
  }: {
    input: OrganizationAccountsInput &
      StartOrganizationAccountConnectionBody & {
        origin?: 'integrations'
        connectionIntent?: CredentialGroupConnectionIntent
      }
    context: OrganizationMembershipContext
  }) {
    const group = await getOrganizationAccountsGroup(context.organizationId)
    if (!group || group.status !== 'active')
      throw new OrchestrationError('not_found', 'Ask an organization admin to set up this source')
    if ('mcpServerId' in input) {
      if (!group.mcpServers.some((server) => server.id === input.mcpServerId && server.enabled))
        throw new OrchestrationError('not_found', 'This account provider is no longer available')
      if (input.oauthCompletionId) {
        return startViewerCredentialGroupMcpOAuth({
          organizationId: context.organizationId,
          userId: context.userId,
          credentialGroupId: group.id,
          mcpServerId: input.mcpServerId,
          completionId: input.oauthCompletionId,
          origin: input.origin,
          connectionIntent: input.connectionIntent ?? { kind: 'create' },
        })
      }
      const { invitationLink, invitationToken } = await createViewerCredentialGroupEnrollment({
        organizationId: context.organizationId,
        userId: context.userId,
        credentialGroupId: group.id,
      })
      return {
        invitationLink,
        authorizationUrl: buildCredentialGroupMcpOAuthStartUrl({
          invitationToken,
          mcpServerId: input.mcpServerId,
        }),
      }
    }
    const option = group.options.find(
      (candidate) => candidate.id === input.optionId && candidate.status === 'active'
    )
    if (!option)
      throw new OrchestrationError('not_found', 'This account option is no longer available')
    if (input.oauthCompletionId) {
      return startViewerCredentialGroupOAuth({
        organizationId: context.organizationId,
        userId: context.userId,
        credentialGroupId: group.id,
        optionId: input.optionId,
        completionId: input.oauthCompletionId,
        origin: input.origin,
        connectionIntent: input.connectionIntent ?? { kind: 'create' },
        loginHint: input.loginHintCredentialId
          ? await viewerLoginHint(context, option.provider, input.loginHintCredentialId)
          : undefined,
      })
    }
    const { invitationLink, invitationToken } = await createViewerCredentialGroupEnrollment({
      organizationId: context.organizationId,
      userId: context.userId,
      credentialGroupId: group.id,
    })
    const url = new URL(invitationLink)
    url.searchParams.set('optionId', input.optionId)
    url.searchParams.set('origin', 'search')
    return {
      invitationLink: url.toString(),
      authorizationUrl: buildCredentialGroupOAuthStartUrl({
        invitationToken,
        optionId: input.optionId,
        origin: 'search',
      }),
    }
  },
})
