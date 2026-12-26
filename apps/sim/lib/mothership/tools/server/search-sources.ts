import { listSearchSourcesContract } from '@/lib/api/contracts/knowledge/connectors'
import {
  type OrganizationSearchSourcesInput,
  organizationSearchSourcesInputSchema,
  type OrganizationSearchSourcesOutput,
  organizationSearchSourcesOutputSchema,
} from '@/lib/api/contracts/mothership-search-sources'
import { cursorRoute } from '@/lib/api/cursor-binding'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { knowledgeDelegationPolicy } from '@/lib/knowledge/application/authorization'
import {
  canConnectPersonally,
  SEARCH_SOURCE_TYPES,
} from '@/lib/knowledge/connectors/search-connectors'
import {
  searchSetupAccessParam,
  searchSetupParam,
} from '@/lib/knowledge/connectors/search-setup-params'
import {
  COPILOT_APPLICATION_DELEGATION_TTL_MS,
  createTrustedOrganizationCopilotPrincipal,
  requireTrustedOrganizationCopilotContext,
} from '@/lib/mothership/auth/application-delegation'
import { authorizeOrganizationChatDelegation } from '@/lib/mothership/chat/organization-chats'
import type { BaseServerTool } from '@/lib/mothership/tools/server/base-tool'
import { organizationRoutes } from '@/lib/navigation/paths'

/** Organization Search controls reuse the product operations and its credential collection UI. */
export const organizationSearchSourcesServerTool: BaseServerTool<
  OrganizationSearchSourcesInput,
  OrganizationSearchSourcesOutput
> = {
  name: 'search_sources',
  inputSchema: organizationSearchSourcesInputSchema,
  outputSchema: organizationSearchSourcesOutputSchema,
  writes: (args) => args.action === 'approve' || args.action === 'custom_save',
  async execute(args, context) {
    if (context?.requestMode !== 'agent' && context?.requestMode !== 'plan')
      throw new OrchestrationError('forbidden', 'Search source controls require Mothership')
    const trusted = requireTrustedOrganizationCopilotContext(context)
    const principal = createTrustedOrganizationCopilotPrincipal(
      { ...trusted, delegationId: `copilot-tool:${trusted.toolCallId}` },
      {
        audience: knowledgeDelegationPolicy.audience,
        ttlMs: COPILOT_APPLICATION_DELEGATION_TTL_MS,
      }
    )
    await authorizeOrganizationChatDelegation.execute({ principal })
    context?.abortSignal?.throwIfAborted()
    context?.userStopSignal?.throwIfAborted()
    const input = organizationSearchSourcesInputSchema.parse(args)
    const owner = { organizationId: trusted.organizationId }
    // Shares the Search page's cursor namespace, so a page cursor stays valid on either surface.
    const sourcesCursorRoute = cursorRoute(listSearchSourcesContract)
    switch (input.action) {
      case 'list': {
        const { listSearchSources } = await import('@/ee/sim-search/application/search-sources')
        const { action, ...filters } = input
        return {
          action,
          ...(await listSearchSources.execute({
            principal,
            input: { ...owner, ...filters, cursorRoute: sourcesCursorRoute },
          })),
        }
      }
      case 'get': {
        const { listSearchSources } = await import('@/ee/sim-search/application/search-sources')
        const page = await listSearchSources.execute({
          principal,
          input: { ...owner, connectorId: input.connectorId, cursorRoute: sourcesCursorRoute },
        })
        const source = page.sources[0]
        if (!source) throw new OrchestrationError('not_found', 'Search source not found')
        return { action: input.action, source }
      }
      case 'providers': {
        const { listSearchIntegrations } =
          await import('@/ee/sim-search/application/search-integrations')
        return {
          action: input.action,
          providers: await listSearchIntegrations.execute({ principal, input: owner }),
        }
      }
      case 'approve': {
        const { approveSearchIntegration } =
          await import('@/ee/sim-search/application/search-integrations')
        return {
          action: input.action,
          ...(await approveSearchIntegration.execute({
            principal,
            input: { ...owner, connectorType: input.connectorType, approved: input.approved },
          })),
        }
      }
      case 'custom_list': {
        const { listOrganizationCustomSources } =
          await import('@/ee/sim-search/application/custom-sources')
        return {
          action: input.action,
          ...(await listOrganizationCustomSources.execute({ principal, input: owner })),
        }
      }
      case 'custom_setup': {
        const { readCustomSourceSearch } =
          await import('@/ee/sim-search/application/custom-source-search')
        return {
          action: input.action,
          ...(await readCustomSourceSearch.execute({
            principal,
            input: { ...owner, sourceId: input.sourceId },
          })),
        }
      }
      case 'custom_tools': {
        const { describeCustomSourceTools } =
          await import('@/ee/sim-search/application/custom-source-search')
        const { action, ...request } = input
        return {
          action,
          ...(await describeCustomSourceTools.execute({
            principal,
            input: { ...owner, ...request },
          })),
        }
      }
      case 'custom_call': {
        const { callCustomSourceTool } =
          await import('@/ee/sim-search/application/custom-source-search')
        const { action, ...request } = input
        return {
          action,
          ...(await callCustomSourceTool.execute({ principal, input: { ...owner, ...request } })),
        }
      }
      case 'custom_try': {
        const { tryCustomSourceSearch } =
          await import('@/ee/sim-search/application/custom-source-search')
        const { action, ...request } = input
        return {
          action,
          ...(await tryCustomSourceSearch.execute({ principal, input: { ...owner, ...request } })),
        }
      }
      case 'custom_save': {
        /** The gate runs a call it is not holding for anyone, so the save checks that it was held. */
        if (!context?.toolApprovalsEnabled)
          throw new OrchestrationError(
            'forbidden',
            'Saving how Search uses a source needs an admin to approve it. Without approvals in this chat, they can save it in the source’s settings under Edit details.'
          )
        const { saveCustomSourceSearch } =
          await import('@/ee/sim-search/application/custom-source-search')
        const { action, ...request } = input
        const { saved, revision, trial } = await saveCustomSourceSearch.execute({
          principal,
          input: { ...owner, ...request },
        })
        return { action, saved, revision, trial }
      }
      case 'setup': {
        const { prepareSearchSource } = await import('@/ee/sim-search/application/sim-search')
        await prepareSearchSource.authorize({
          principal,
          input: { ...owner, connectorType: input.connectorType, accessMode: input.accessMode },
        })
        const entry = SEARCH_SOURCE_TYPES.find(([type]) => type === input.connectorType)
        if (!entry || !searchSetupParam.parser.parse(input.connectorType))
          throw new OrchestrationError('validation', 'This Search source is not supported')
        const [, meta] = entry
        if (input.accessMode === 'admin' ? !meta.mirrorsSourceAcls : !canConnectPersonally(meta))
          throw new OrchestrationError(
            'validation',
            'This Search source does not support that access mode'
          )
        const query = new URLSearchParams({ [searchSetupParam.key]: input.connectorType })
        if (input.accessMode === 'members') query.set(searchSetupAccessParam.key, 'members')
        return {
          action: input.action,
          connectorType: input.connectorType,
          name: meta.name,
          accessMode: input.accessMode,
          setupUrl: `${organizationRoutes(trusted.organizationId).settingsSection('integrations')}?${query}`,
          status: 'requires_user_setup',
        }
      }
    }
  },
}
