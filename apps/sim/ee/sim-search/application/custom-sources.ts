import { organizationMcpTool } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { evictReconfiguredMcpServers } from '@/lib/credential-groups/application/configure-organization-mcp'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import {
  loadCustomMcpRuntimeCredential,
  ManagedMcpCredentialError,
  saveManagedMcpToolSnapshot,
} from '@/lib/credentials/managed-mcp'
import { knowledgeDelegationPolicy } from '@/lib/knowledge/application/authorization'
import { createManagedMcpAuthProvider } from '@/lib/mcp/application/managed-auth-provider'
import { mcpService } from '@/lib/mcp/service'
import { toManagedMcpToolSnapshots } from '@/lib/mcp/tool-snapshot'
import {
  createCustomSource,
  type CustomSourceConnectionInput,
  inspectCustomSource,
  listCustomSources,
  loadCustomSource,
  removeCustomSource,
  setCustomSourceOn,
  updateCustomSource,
  withLockedCustomSource,
} from '@/ee/sim-search/lib/custom-sources/store'
import {
  type CustomSourceToolDecision,
  listCustomSourceTools,
  saveCustomSourceTools,
} from '@/ee/sim-search/lib/custom-sources/tools'

export const customSourceOperations = {
  list: defineOrganizationOperation({
    id: 'custom_search_sources.list',
    minimumRole: 'member',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: knowledgeDelegationPolicy.audience,
    delegatedServices: ['copilot'],
    contentDelivery: 'none',
    capability: 'integrations.manage',
  }),
  inspect: defineOrganizationOperation({
    id: 'custom_search_sources.inspect',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  create: defineOrganizationOperation({
    id: 'custom_search_sources.create',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  get: defineOrganizationOperation({
    id: 'custom_search_sources.get',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  update: defineOrganizationOperation({
    id: 'custom_search_sources.update',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  refreshTools: defineOrganizationOperation({
    id: 'custom_search_sources.tools.refresh',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  sortTools: defineOrganizationOperation({
    id: 'custom_search_sources.tools.sort',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  setIcon: defineOrganizationOperation({
    id: 'custom_search_sources.set_icon',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  setOn: defineOrganizationOperation({
    id: 'custom_search_sources.set_on',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  remove: defineOrganizationOperation({
    id: 'custom_search_sources.remove',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
} as const

interface OrganizationInput {
  organizationId: string
}
interface SourceInput extends OrganizationInput {
  sourceId: string
}
interface Execution<I> {
  input: I
  context: OrganizationMembershipContext
}

/** Audited against the connected accounts, which hold the source's sign-in and people's grants. */
export const auditCustomSource = (
  source: { groupId: string | null; name: string },
  description: string
) =>
  source.groupId
    ? { resourceId: source.groupId, resourceName: 'Connected accounts', description }
    : null

/** A person sees sources that are on, or that they still have an account with to disconnect. */
export const listOrganizationCustomSources = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.list,
  async execute({ context }: Execution<OrganizationInput>) {
    const sources = await listCustomSources(context.organizationId, context.userId)
    const canManage = context.role === 'owner' || context.role === 'admin'
    return {
      sources: canManage
        ? sources
        : sources.filter((source) => source.status === 'on' || source.account),
    }
  },
})

export const inspectOrganizationCustomSource = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.inspect,
  execute: ({ input }: Execution<OrganizationInput & { url: string }>) =>
    inspectCustomSource(input.url),
})

export const createOrganizationCustomSource = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.create,
  execute: ({
    input: { organizationId: _, ...connection },
    context,
  }: Execution<OrganizationInput & CustomSourceConnectionInput>) =>
    createCustomSource(context.organizationId, context.userId, connection),
  projectAudit: (source) => auditCustomSource(source, `Added the custom source ${source.name}`),
})

export const getOrganizationCustomSource = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.get,
  async execute({ input, context }: Execution<SourceInput>) {
    const source = await loadCustomSource(context.organizationId, input.sourceId)
    const [tools, listed] = await Promise.all([
      listCustomSourceTools(source, context.userId),
      listCustomSources(context.organizationId, context.userId),
    ])
    return {
      source: {
        sourceId: source.id,
        serverId: source.serverId,
        name: source.name,
        iconUrl: source.iconUrl,
        status: source.status,
        url: source.url ?? '',
        authorizationServer: source.authorizationServer ?? '',
        headerNames: Object.keys(source.headers),
        oauthClientId: source.oauthClientId,
        hasOauthClientSecret: source.oauthClientSecret !== null,
        configVersion: source.oauthConfigVersion,
        account: listed.find((entry) => entry.sourceId === source.id)?.account ?? null,
        tools,
      },
    }
  },
})

export const updateOrganizationCustomSource = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.update,
  execute: ({
    input: { organizationId: _, sourceId, ...connection },
    context,
  }: Execution<SourceInput & CustomSourceConnectionInput & { configVersion: number }>) =>
    updateCustomSource(context.organizationId, context.userId, sourceId, connection),
  projectAudit: (source) =>
    auditCustomSource(
      source,
      source.reconnect
        ? `Changed how the custom source ${source.name} connects, so everyone reconnects`
        : `Renamed the custom source ${source.name}`
    ),
  async afterSuccess({ result }) {
    if (result.reconnect)
      await evictReconfiguredMcpServers({
        resetMcpServerIds: [result.serverId],
        retiredMcpConnectionIds: result.connectionIds,
      })
  },
})

/** Lists the source's tools again with the admin's own account, so new ones appear for sorting. */
// audit-exempt: refreshes only the admin's own saved tool list; a new tool stays off until sorting it, which is audited
export const refreshOrganizationCustomSourceTools = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.refreshTools,
  async execute({ input, context }: Execution<SourceInput>) {
    const { organizationId, userId } = context
    await loadCustomSource(organizationId, input.sourceId)
    const account = (await listCustomSources(organizationId, userId)).find(
      (entry) => entry.sourceId === input.sourceId
    )?.account
    if (account?.status !== 'active')
      throw new OrchestrationError('validation', 'Connect your own account to check for new tools')
    try {
      const runtime = await loadCustomMcpRuntimeCredential({
        credentialId: account.credentialId,
        organizationId,
        userId,
      })
      const tools = await mcpService.discoverManagedMcpTools(
        runtime.mcpServerId,
        runtime.scope,
        {
          credentialId: runtime.credentialId,
          loadProvider: async () =>
            createManagedMcpAuthProvider(
              await loadCustomMcpRuntimeCredential({
                credentialId: runtime.credentialId,
                organizationId,
                userId,
              })
            ),
        },
        undefined,
        { requireComplete: true }
      )
      await saveManagedMcpToolSnapshot(
        runtime.credentialId,
        toManagedMcpToolSnapshots(tools),
        runtime.oauthConfigVersion,
        runtime.grantedAt
      )
    } catch (error) {
      if (error instanceof ManagedMcpCredentialError && error.statusCode !== 500)
        throw new OrchestrationError('validation', 'Reconnect your account and try again', {
          cause: error,
        })
      throw new OrchestrationError('unavailable', "The server didn't list its tools. Try again.", {
        cause: error,
      })
    }
    return { success: true as const }
  },
})

export const sortOrganizationCustomSourceTools = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.sortTools,
  execute: ({ input, context }: Execution<SourceInput & { tools: CustomSourceToolDecision[] }>) =>
    withLockedCustomSource(
      context.organizationId,
      context.userId,
      input.sourceId,
      async (tx, source) => ({
        groupId: source.groupId,
        name: source.name,
        changed: await saveCustomSourceTools(tx, source, context.userId, input.tools),
      })
    ),
  projectAudit: (result) =>
    result.changed > 0
      ? auditCustomSource(
          result,
          `Changed ${result.changed} tools of the custom source ${result.name}`
        )
      : null,
})

export const setOrganizationCustomSourceOn = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.setOn,
  execute: ({ input, context }: Execution<SourceInput & { on: boolean }>) =>
    withLockedCustomSource(
      context.organizationId,
      context.userId,
      input.sourceId,
      async (tx, source) => {
        if (input.on) {
          const [sorted] = await tx
            .select({ name: organizationMcpTool.name })
            .from(organizationMcpTool)
            .where(eq(organizationMcpTool.sourceId, source.id))
            .limit(1)
          if (!sorted)
            throw new OrchestrationError(
              'validation',
              'Sort the tools before you turn this source on'
            )
        }
        await setCustomSourceOn(tx, context.organizationId, source.id, input.on)
        return {
          groupId: source.groupId,
          name: source.name,
          on: input.on,
          changed: (source.status === 'on') !== input.on,
        }
      }
    ),
  projectAudit: (result) =>
    result.changed
      ? auditCustomSource(
          result,
          `Turned the custom source ${result.name} ${result.on ? 'on' : 'off'}`
        )
      : null,
})

export const removeOrganizationCustomSource = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.remove,
  execute: ({ input, context }: Execution<SourceInput>) =>
    removeCustomSource(context.organizationId, context.userId, input.sourceId),
  projectAudit: (source) => auditCustomSource(source, `Removed the custom source ${source.name}`),
  afterSuccess: ({ result }) =>
    evictReconfiguredMcpServers({
      resetMcpServerIds: [result.serverId],
      retiredMcpConnectionIds: [],
    }),
})
