import { AuditAction, auditChanges, AuditResourceType } from '@sim/audit'
import { requirePrincipalSubjectUserId, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  credential,
  knowledgeBase,
  knowledgeConnector,
  organization,
  organizationSearchIntegration,
} from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { and, eq, exists, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import type { SearchSourceAudience } from '@/lib/api/contracts/knowledge/search-integrations'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { CredentialGroupProviderConfigurationError } from '@/lib/credential-groups/provider-adapter'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import {
  addOrganizationAccountProvider,
  ensureWorkspaceAccountsGroup,
} from '@/lib/credential-groups/service'
import { listCredentialProviderCatalog } from '@/lib/credentials/application/provider-catalog'
import { resolveKnowledgeAccessAvailability } from '@/lib/knowledge/access/availability'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveKnowledgeOwnerContext } from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import {
  defaultLiveSearchPolicy,
  LIVE_SEARCH_SERVICE_PROVIDERS,
  type LiveSearchPolicy,
  normalizeLiveSearchPolicy,
} from '@/lib/knowledge/live/policy-schema'
import { livePolicyFor, loadLiveSearchPolicies } from '@/lib/knowledge/live/policy-store'
import { isSearchProviderEnabled } from '@/lib/knowledge/live/provider-rollout'
import { loadLiveServiceSource } from '@/lib/knowledge/live/service-sources'
import {
  LIVE_SEARCH_SOURCE_TYPES,
  liveSearchMcpConnector,
  liveSearchMemberAccountProvider,
  liveSearchSavedMemberProvider,
} from '@/lib/knowledge/live/source-catalog'
import {
  listOrganizationSearchApprovals,
  lockOrganizationSearchApproval,
} from '@/lib/knowledge/search/integration-policy'
import {
  isLiveSearchProviderId,
  supportsLiveSearchMode,
} from '@/lib/knowledge/search/live-provider-catalog'
import { listSearchSourceAccess, searchViewer } from '@/lib/knowledge/search/source-access'
import { evictMcpServerConnections } from '@/lib/mcp/connection-pool'
import { GITHUB_INSTALLATION_PROVIDER_ID } from '@/lib/oauth/github-installation-types'
import { refuseCapability } from '@/lib/permission-groups/capabilities'
import { isOrganizationCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { setDefaultGroupSearchSource } from '@/lib/permission-groups/group-manager'
import { isOrganizationAdminOrOwner } from '@/lib/workspaces/permissions/utils'
import { getConnectorMeta } from '@/connectors/registry'
import {
  countSourceAccountPeople,
  disconnectSourceAccounts,
  type SourceAccountOwners,
} from '@/ee/sim-search/lib/source-accounts'
import {
  addOrganizationSearchMcpProvider,
  prepareSearchMcpProvider,
} from '@/ee/sim-search/live/member-setup'

interface SearchIntegrationInput {
  organizationId: string
}
interface ApproveSearchIntegrationInput extends SearchIntegrationInput {
  connectorType: string
  approved: boolean
  policy?: LiveSearchPolicy
  /**
   * Also disconnects the accounts of everyone losing the source: all of them when it is removed,
   * or those without a grant when it is limited to people with one.
   */
  disconnectAccounts?: boolean
  audience?: SearchSourceAudience
  /**
   * With `audience`, also turns the source on, keeping any policy it has. Otherwise an audience sent
   * without a policy changes only who can use a source that is already on.
   */
  turnOn?: boolean
}

/** How many people have connected a source, shown before an administrator removes or limits it. */
export const readSearchIntegrationAccounts = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.readSearchIntegrationAccounts,
  resolveContext: ({
    input,
  }: {
    input: SearchIntegrationInput & { connectorType: string; owners: SourceAccountOwners }
  }) => resolveKnowledgeOwnerContext({ organizationId: input.organizationId }),
  async execute({ input, context, principal }) {
    if (!context.organizationId)
      throw new OrchestrationError('validation', 'Organization is required')
    if (!isLiveSearchProviderId(input.connectorType))
      throw new OrchestrationError('validation', 'This integration is not supported by Sim Search')
    const [people, withheld] = await Promise.all([
      countSourceAccountPeople(context.organizationId, input.connectorType, input.owners),
      isOrganizationCapabilityWithheld(
        context.organizationId,
        resolvePrincipalSubjectUserId(principal) ?? null,
        'integrations.manage'
      ),
    ])
    return { people, canDisconnect: !withheld }
  },
})

export const listSearchIntegrations = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.listSearchIntegrations,
  resolveContext: ({ input }: { input: SearchIntegrationInput }) =>
    resolveKnowledgeOwnerContext({ organizationId: input.organizationId }),
  async execute({ context, principal }) {
    if (!context.organizationId)
      throw new OrchestrationError('validation', 'Organization is required')
    const viewer = searchViewer(principal)
    const [access, isAdmin] = await Promise.all([
      listSearchSourceAccess(context.organizationId, viewer),
      isOrganizationAdminOrOwner(viewer.userId, context.organizationId),
    ])
    const policies = await loadLiveSearchPolicies({ organizationId: context.organizationId })
    const scope = { kind: 'organization', organizationId: context.organizationId } as const
    const [zoomEnabled, providerCatalog] = await Promise.all([
      isSearchProviderEnabled('zoom', scope),
      listCredentialProviderCatalog(principal, { organizationId: context.organizationId }),
    ])
    const availableSavedProviders = new Set(
      providerCatalog.flatMap((entry) =>
        entry.type === 'service_account' && entry.available ? [entry.providerId] : []
      )
    )
    /** What the default group alone allows, whatever grants the administrator reading it holds. */
    const everyone = isAdmin
      ? await listSearchSourceAccess(context.organizationId, { ...viewer, grants: false })
      : null
    const integrations = LIVE_SEARCH_SOURCE_TYPES.map(([connectorType]) => {
      const savedProviderId = liveSearchSavedMemberProvider(connectorType)
      const { approved = false, withheld = false } = access.get(connectorType) ?? {}
      return {
        connectorType,
        approved: isAdmin ? approved : approved && !withheld,
        ...(approved && withheld ? { withheld } : {}),
        ...(approved && everyone
          ? {
              audience: everyone.get(connectorType)?.withheld
                ? ('granted' as const)
                : ('everyone' as const),
            }
          : {}),
        ...(policies
          ? {
              policy: livePolicyFor(policies, connectorType),
              available:
                (connectorType !== 'zoom' || zoomEnabled) &&
                (!savedProviderId || availableSavedProviders.has(savedProviderId)),
            }
          : {}),
      }
    })
    const servicePolicies = integrations.filter(
      (integration) =>
        integration.approved &&
        integration.available !== false &&
        integration.policy?.accessMode === 'service_account' &&
        supportsLiveSearchMode(integration.connectorType, 'service_account')
    )
    const availability = servicePolicies.length
      ? await resolveKnowledgeAccessAvailability(context)
      : null
    const candidates = servicePolicies.filter(
      (integration) =>
        availability?.sourceMirrored &&
        (availability.memberScoped ||
          (integration.connectorType !== 'github' &&
            !getConnectorMeta(integration.connectorType)?.requiresMemberIdentity))
    )
    const configured = candidates.length
      ? await db
          .select({ provider: sql<string>`requested.provider` })
          .from(
            sql`(VALUES ${sql.join(
              candidates.map(
                (integration) =>
                  sql`(${integration.connectorType}::text, ${integration.policy?.sourceId ?? null}::text)`
              ),
              sql`, `
            )}) AS requested(provider, source_id)`
          )
          .where(
            exists(
              db
                .select({ id: knowledgeConnector.id })
                .from(knowledgeConnector)
                .innerJoin(knowledgeBase, eq(knowledgeBase.id, knowledgeConnector.knowledgeBaseId))
                .where(
                  and(
                    eq(knowledgeBase.organizationId, context.organizationId),
                    eq(knowledgeBase.isSearchIndex, true),
                    isNull(knowledgeBase.deletedAt),
                    eq(knowledgeConnector.connectorType, sql`requested.provider`),
                    inArray(knowledgeConnector.status, ['active', 'pending', 'syncing', 'error']),
                    isNull(knowledgeConnector.archivedAt),
                    isNull(knowledgeConnector.deletedAt),
                    or(
                      and(
                        sql`requested.provider = 'github'`,
                        eq(knowledgeConnector.accessMode, 'members'),
                        ne(knowledgeConnector.memberSyncStatus, 'disabled'),
                        sql`jsonb_typeof(${knowledgeConnector.sourceConfig}::jsonb->'githubRepositoryId') = 'string'`,
                        exists(
                          db
                            .select({ id: credential.id })
                            .from(credential)
                            .where(
                              and(
                                eq(credential.id, knowledgeConnector.credentialId),
                                eq(credential.organizationId, context.organizationId),
                                eq(credential.type, 'service_account'),
                                eq(credential.providerId, GITHUB_INSTALLATION_PROVIDER_ID),
                                isNull(credential.revokedAt)
                              )
                            )
                        )
                      ),
                      and(
                        sql`requested.provider <> 'github'`,
                        eq(knowledgeConnector.accessMode, 'admin'),
                        or(
                          and(
                            sql`requested.provider = 'gitlab'`,
                            isNotNull(knowledgeConnector.encryptedApiKey)
                          ),
                          and(
                            sql`requested.provider <> 'gitlab'`,
                            eq(knowledgeConnector.id, sql`requested.source_id`),
                            isNotNull(knowledgeConnector.credentialId)
                          )
                        )
                      )
                    )
                  )
                )
            )
          )
      : []
    const configuredProviders = new Set(configured.map((row) => row.provider))
    return integrations.map((integration) => ({
      ...integration,
      configuredServiceSource: configuredProviders.has(integration.connectorType),
    }))
  },
})

/** Another admin's edit can hold the organization's locks; the caller can simply save again. */
function rethrowBusySave(error: unknown): never {
  if (['55P03', '40P01'].includes(getPostgresErrorCode(error) ?? ''))
    throw new OrchestrationError(
      'conflict',
      'These settings are being updated by another request. Please try again.'
    )
  throw error
}

/** Live source approval configures member sign-in without connecting anyone or starting indexing. */
export const approveSearchIntegration = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.approveSearchIntegration,
  resolveContext: ({ input }: { input: ApproveSearchIntegrationInput }) =>
    resolveKnowledgeOwnerContext({ organizationId: input.organizationId }),
  async execute({ input, context, principal }) {
    const { organizationId } = context
    if (!organizationId) throw new OrchestrationError('validation', 'Organization is required')
    const source = LIVE_SEARCH_SOURCE_TYPES.find(([type]) => type === input.connectorType)
    if (!source) {
      throw new OrchestrationError('validation', 'This integration is not supported by Sim Search')
    }
    const audienceOnly = input.audience !== undefined && !input.policy && !input.turnOn
    const limiting = audienceOnly && input.audience === 'granted'
    if (input.approved && input.disconnectAccounts && !limiting)
      throw new OrchestrationError(
        'validation',
        'Accounts can be disconnected only when removing a source or limiting who can use it'
      )
    const requireIntegrationsManage = async () => {
      /** permission-group-enforced: integrations.manage: adding sign-in or disconnecting accounts is part of this explicit source action. */
      if (
        await isOrganizationCapabilityWithheld(
          organizationId,
          resolvePrincipalSubjectUserId(principal) ?? null,
          'integrations.manage'
        )
      )
        refuseCapability('integrations.manage')
    }
    if (input.disconnectAccounts) await requireIntegrationsManage()
    const [connectorType] = source
    if (
      input.approved &&
      !(await isSearchProviderEnabled(input.connectorType, {
        kind: 'organization',
        organizationId: context.organizationId,
      }))
    )
      throw new OrchestrationError(
        'forbidden',
        'Zoom Search is not available for this organization'
      )
    const { audience } = input
    if (audience && !input.approved)
      throw new OrchestrationError('validation', 'Approve the source to choose who can use it')
    /**
     * Here only who can use the source changes: no account setup, and a source another
     * admin has since turned off stays off.
     */
    if (audience && audienceOnly) {
      const { audienceChange, disconnected } = await db
        .transaction(async (tx) => {
          await lockOrganizationSearchApproval(tx, organizationId)
          await acquireOrganizationMutationLock(tx, organizationId)
          const approvals = await listOrganizationSearchApprovals(organizationId, tx)
          if (approvals.get(connectorType) !== true)
            throw new OrchestrationError(
              'conflict',
              'This source is no longer on. Add it again to choose who can use it.'
            )
          /** Grants change only under the mutation lock held here, so the people with one are settled. */
          const disconnected = input.disconnectAccounts
            ? await disconnectSourceAccounts(tx, organizationId, connectorType, 'without_grant')
            : undefined
          return {
            disconnected,
            audienceChange: await setDefaultGroupSearchSource(
              tx,
              organizationId,
              connectorType,
              audience
            ),
          }
        })
        .catch(rethrowBusySave)
      return {
        connectorType,
        approved: true,
        changed: false,
        memberAccounts: undefined,
        disconnected,
        audienceChange,
      }
    }
    const memberProvider = input.approved
      ? input.connectorType === 'slack'
        ? 'slack'
        : liveSearchMemberAccountProvider(input.connectorType)
      : null
    const mcpProvider = input.approved ? liveSearchMcpConnector(input.connectorType) : null
    if (memberProvider || mcpProvider) {
      await requireIntegrationsManage()
      if (
        !(await isScopedCredentialGroupsAvailable({
          kind: 'organization',
          organizationId: context.organizationId,
        }))
      )
        throw new OrchestrationError('not_found', 'Connected accounts is not available')
    }
    let policy: LiveSearchPolicy | undefined
    if (input.policy) {
      try {
        policy = normalizeLiveSearchPolicy(input.connectorType, input.policy)
        if (input.connectorType === 'gitlab') {
          if (policy.accessMode === 'member') throw new Error('GitLab requires a service account')
          policy = { ...defaultLiveSearchPolicy('gitlab'), accessMode: 'service_account' }
        } else if (policy.accessMode === 'service_account') {
          if (!LIVE_SEARCH_SERVICE_PROVIDERS.includes(input.connectorType))
            throw new Error('Select a supported service account source')
          policy = {
            ...defaultLiveSearchPolicy(),
            accessMode: 'service_account',
            ...(input.connectorType !== 'github' ? { sourceId: policy.sourceId } : {}),
          }
        } else {
          policy = defaultLiveSearchPolicy()
        }
      } catch {
        throw new OrchestrationError('validation', 'Check the search scope and resource IDs.')
      }
      if (policy.accessMode === 'service_account' && policy.sourceId) {
        try {
          await loadLiveServiceSource(
            { organizationId: context.organizationId },
            input.connectorType,
            policy.sourceId,
            { requireApproved: false }
          )
        } catch (error) {
          if (error instanceof NativeSearchError)
            throw new OrchestrationError('validation', error.message)
          throw error
        }
      }
    }
    const saveApproval = (connection: Pick<typeof db, 'insert'>) =>
      connection
        .insert(organizationSearchIntegration)
        .values({
          organizationId: context.organizationId,
          connectorType: input.connectorType,
          approved: input.approved,
        })
        .onConflictDoUpdate({
          target: [
            organizationSearchIntegration.organizationId,
            organizationSearchIntegration.connectorType,
          ],
          set: { approved: input.approved, updatedAt: new Date() },
          setWhere: sql`${organizationSearchIntegration.approved} IS DISTINCT FROM ${input.approved}`,
        })
        .returning({ connectorType: organizationSearchIntegration.connectorType })
    const mcpSetup = mcpProvider
      ? await prepareSearchMcpProvider(context.organizationId, mcpProvider)
      : null
    let memberAccounts: { groupId: string; changed: boolean } | undefined
    const { saved, audienceChange, disconnected } = await db
      .transaction(async (tx) => {
        await lockOrganizationSearchApproval(tx, context.organizationId!)
        /** Before any row lock below: Assistant actions take this lock, then the credential group. */
        if (audience) await acquireOrganizationMutationLock(tx, organizationId)
        /** Slack sign-in belongs to Slack setup (bot install or admin verification), not approval. */
        if (memberProvider === 'slack') {
          const group = await ensureWorkspaceAccountsGroup(
            { kind: 'organization', organizationId },
            requirePrincipalSubjectUserId(principal),
            undefined,
            tx
          )
          memberAccounts = { groupId: group.id, changed: group.created }
        } else if (memberProvider)
          memberAccounts = await addOrganizationAccountProvider(
            context.organizationId!,
            requirePrincipalSubjectUserId(principal),
            { provider: memberProvider, label: source[1].name },
            tx
          ).catch((error: unknown) => {
            if (error instanceof CredentialGroupProviderConfigurationError)
              throw new OrchestrationError('validation', error.message)
            throw error
          })
        if (mcpSetup)
          memberAccounts = await addOrganizationSearchMcpProvider(
            context.organizationId!,
            requirePrincipalSubjectUserId(principal),
            mcpSetup,
            tx
          )
        if (policy)
          await tx
            .update(organization)
            .set({
              metadata: sql`jsonb_set(COALESCE(${organization.metadata}::jsonb, '{}'::jsonb), '{liveSearchPolicies}', COALESCE(${organization.metadata}::jsonb->'liveSearchPolicies', '{}'::jsonb) || jsonb_build_object(${input.connectorType}::text, ${JSON.stringify(policy)}::jsonb))::json`,
            })
            .where(eq(organization.id, context.organizationId!))
        const saved = await saveApproval(tx)
        const disconnected = input.disconnectAccounts
          ? await disconnectSourceAccounts(tx, organizationId, connectorType, 'everyone')
          : undefined
        /** Last, because it takes the permission-group lock, which no other lock may follow. */
        const audienceChange = audience
          ? await setDefaultGroupSearchSource(tx, organizationId, connectorType, audience)
          : null
        return { saved, audienceChange, disconnected }
      })
      .catch(rethrowBusySave)
    return {
      connectorType: input.connectorType,
      approved: input.approved,
      changed: saved.length > 0 || Boolean(policy) || Boolean(memberAccounts?.changed),
      memberAccounts,
      disconnected,
      audienceChange,
      ...(policy ? { policy } : {}),
    }
  },
  projectAudit: ({ context, result }) => [
    ...(result.changed
      ? [
          {
            action: AuditAction.ORGANIZATION_UPDATED,
            resourceType: AuditResourceType.ORGANIZATION,
            resourceId: context.organizationId,
            description: `${result.policy ? 'Updated search scope for' : result.approved ? 'Approved' : 'Deactivated'} ${result.connectorType} for Sim Search`,
            metadata: { connectorType: result.connectorType, approved: result.approved },
          },
          ...(result.memberAccounts?.changed
            ? [
                {
                  action: AuditAction.CREDENTIAL_GROUP_UPDATED,
                  resourceType: AuditResourceType.CREDENTIAL_GROUP,
                  resourceId: result.memberAccounts.groupId,
                  description:
                    result.connectorType === 'slack'
                      ? 'Created connected accounts for Slack Sim Search'
                      : `Configured ${result.connectorType} member sign-in for Sim Search`,
                  metadata: { connectorType: result.connectorType },
                },
              ]
            : []),
        ]
      : []),
    ...(
      [
        [AuditAction.CREDENTIAL_UPDATED, result.disconnected?.revokedIds ?? []],
        [AuditAction.CREDENTIAL_DELETED, result.disconnected?.deletedIds ?? []],
      ] as const
    ).flatMap(([action, credentialIds]) =>
      credentialIds.length
        ? [
            {
              action,
              resourceType: AuditResourceType.ORGANIZATION,
              resourceId: context.organizationId,
              description: result.approved
                ? `Disconnected ${result.connectorType} accounts of people without a grant`
                : `Disconnected every ${result.connectorType} account members connected`,
              metadata: {
                connectorType: result.connectorType,
                people: result.disconnected?.people,
                credentialIds,
              },
            },
          ]
        : []
    ),
    ...(result.audienceChange
      ? [
          {
            action: AuditAction.PERMISSION_GROUP_UPDATED,
            resourceType: AuditResourceType.PERMISSION_GROUP,
            resourceId: result.audienceChange.id,
            resourceName: result.audienceChange.name,
            description: `Changed who can use ${result.connectorType} in Sim Search`,
            metadata: {
              changes: auditChanges(
                { ...result.audienceChange.previous },
                { ...result.audienceChange.config }
              ),
            },
          },
        ]
      : []),
  ],
  afterSuccess: async ({ result }) => {
    await Promise.all(
      (result.disconnected?.mcpCredentialIds ?? []).map((credentialId) =>
        evictMcpServerConnections(credentialId, 'administrator disconnected a Search source')
      )
    )
  },
})
