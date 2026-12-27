import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { organizationMcpSource } from '@sim/db/schema'
import { truncateAtCodePoint } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import {
  type CustomSearchSetup,
  customSearchSetupSchema,
  type CustomSearchState,
} from '@/lib/api/contracts/custom-search-setup'
import { admitContent } from '@/lib/core/application/content-delivery'
import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import { loadSortedCustomMcpTools } from '@/lib/custom-mcp/account'
import { withoutAccessLinks, withoutBlanks } from '@/lib/custom-mcp/search-engine'
import {
  type CustomMcpSearchSession,
  openCustomMcpSearchSession,
} from '@/lib/custom-mcp/search-session'
import { needsNewDecision } from '@/lib/custom-mcp/tool-policy'
import { knowledgeDelegationPolicy } from '@/lib/knowledge/application/authorization'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { auditCustomSource } from '@/ee/sim-search/application/custom-sources'
import {
  checkSearchSetup,
  presetSearchSetup,
  saveSearchSetup,
  trySearchSetup,
  withServerWords,
} from '@/ee/sim-search/lib/custom-sources/search-setup'
import {
  loadCustomSource,
  requireOwnAccount,
  withLockedCustomSource,
} from '@/ee/sim-search/lib/custom-sources/store'
import { loadOwnListedTools } from '@/ee/sim-search/lib/custom-sources/tools'

/** Settings and Mothership acting for an admin run the same operations. */
export const customSourceSearchOperations = {
  read: defineOrganizationOperation({
    id: 'custom_search_sources.search.read',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: knowledgeDelegationPolicy.audience,
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  describeTools: defineOrganizationOperation({
    id: 'custom_search_sources.search.describe_tools',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: knowledgeDelegationPolicy.audience,
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  callTool: defineOrganizationOperation({
    id: 'custom_search_sources.search.call_tool',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: knowledgeDelegationPolicy.audience,
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
    contentDelivery: 'sourced',
  }),
  try: defineOrganizationOperation({
    id: 'custom_search_sources.search.try',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: knowledgeDelegationPolicy.audience,
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
    contentDelivery: 'sourced',
  }),
  save: defineOrganizationOperation({
    id: 'custom_search_sources.search.save',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: knowledgeDelegationPolicy.audience,
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
    contentDelivery: 'sourced',
  }),
  remove: defineOrganizationOperation({
    id: 'custom_search_sources.search.remove',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: knowledgeDelegationPolicy.audience,
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
} as const

interface SourceInput {
  organizationId: string
  sourceId: string
}
interface Execution<I> {
  input: I
  context: OrganizationMembershipContext
  principal: Principal
}

const TRIAL_DEADLINE_MS = 45_000
const TOOL_RESULT_CHARACTERS = 20_000
const OUTPUT_SCHEMA_CHARACTERS = 8000
const DESCRIPTION_CHARACTERS = 300

/** Runs with the admin's own connected account, on the read tools an admin added. */
async function withOwnAccount<T>(
  { organizationId, userId }: OrganizationMembershipContext,
  sourceId: string,
  run: (session: CustomMcpSearchSession, signal: AbortSignal) => Promise<T>,
  surface: 'setup' | 'setup_call' = 'setup'
): Promise<T> {
  const account = await requireOwnAccount(organizationId, userId, sourceId)
  const signal = AbortSignal.timeout(TRIAL_DEADLINE_MS)
  const session = await openCustomMcpSearchSession({
    organizationId,
    userId,
    credentialId: account.credentialId,
    surface,
    signal,
    searches: 4,
  })
  try {
    return await run(session, signal)
  } catch (error) {
    if (error instanceof OrchestrationError) throw error
    if (!(error instanceof NativeSearchError))
      throw new OrchestrationError('unavailable', 'The source did not answer. Try again.', {
        cause: error,
      })
    throw new OrchestrationError(
      error.status === 'unavailable' ? 'validation' : 'unavailable',
      withServerWords(error),
      { cause: error }
    )
  } finally {
    await session.close()
  }
}

/** The tools Search may use: the ones an admin added as read that this account sees now. */
async function readToolsOf(session: CustomMcpSearchSession, sourceId: string) {
  const [tools, sorted] = await Promise.all([session.tools(), loadSortedCustomMcpTools(sourceId)])
  return tools.filter((tool) => sorted.get(tool.name)?.effect === 'read')
}

function savedSetup(source: { searchSetup: unknown }): CustomSearchSetup | null {
  return customSearchSetupSchema.nullable().catch(null).parse(source.searchSetup)
}

/**
 * Whether the setup calls a tool an admin has not added as read, or one the admin's own account no
 * longer lists as such. Other people's lists are not used, since each account can see different tools.
 */
async function lacksTool(
  setup: CustomSearchSetup,
  source: { id: string; serverId: string },
  userId: string
) {
  const [own, sorted] = await Promise.all([
    loadOwnListedTools(source.serverId, userId),
    loadSortedCustomMcpTools(source.id),
  ])
  return setup.recordTypes
    .flatMap(({ searches, list, read }) => [...searches, ...(list ? [list] : []), read])
    .some(({ tool: name }) => {
      const added = sorted.get(name)
      if (added?.effect !== 'read') return true
      if (!own) return false
      const current = own.get(name)
      return !current || needsNewDecision(added, current)
    })
}

export const readCustomSourceSearch = defineOrganizationAccountsUseCase({
  operation: customSourceSearchOperations.read,
  async execute({ input, context }: Execution<SourceInput>): Promise<CustomSearchState> {
    const source = await loadCustomSource(context.organizationId, input.sourceId)
    const setup = savedSetup(source)
    const brokenReason =
      setup && (await lacksTool(setup, source, context.userId))
        ? 'tool_unavailable'
        : source.searchSetupBrokenReason
    return {
      state: brokenReason ? 'broken' : source.searchSetup ? 'working' : 'none',
      brokenReason,
      revision: source.searchSetupRevision,
      setup,
      preset: presetSearchSetup(source.url),
    }
  },
})

/** Every read tool in brief, or the full inputs of the ones named. */
// audit-exempt: lists the server's tools with the admin's own account and changes nothing
export const describeCustomSourceTools = defineOrganizationAccountsUseCase({
  operation: customSourceSearchOperations.describeTools,
  async execute({ input, context }: Execution<SourceInput & { names?: string[] }>) {
    await loadCustomSource(context.organizationId, input.sourceId)
    return withOwnAccount(context, input.sourceId, async (session) => {
      const tools = await readToolsOf(session, input.sourceId)
      const { names } = input
      if (!names)
        return {
          tools: tools.map(({ name, description = '' }) => ({
            name,
            description: truncateAtCodePoint(description, DESCRIPTION_CHARACTERS),
          })),
        }
      return {
        tools: tools
          .filter(({ name }) => names.includes(name))
          .map(({ name, description = '', inputSchema, outputSchema }) => ({
            name,
            description,
            inputSchema,
            /** A long one says less than calling the tool, which shows the fields that are filled. */
            ...(outputSchema && JSON.stringify(outputSchema).length <= OUTPUT_SCHEMA_CHARACTERS
              ? { outputSchema }
              : {}),
          })),
      }
    })
  },
})

/** Calls one read tool, so whoever writes the setup sees what the source really returns. */
// audit-exempt: calls only a read tool with the admin's own account and changes nothing
export const callCustomSourceTool = defineOrganizationAccountsUseCase({
  operation: customSourceSearchOperations.callTool,
  async execute({
    input,
    context,
    principal,
  }: Execution<SourceInput & { tool: string; arguments: Record<string, unknown> }>) {
    /** Live content of the admin's own account carries no stored provenance. */
    await admitContent(principal, [])
    await loadCustomSource(context.organizationId, input.sourceId)
    return withOwnAccount(
      context,
      input.sourceId,
      async (session) => {
        const text = withoutAccessLinks(
          JSON.stringify(withoutBlanks(await session.call(input.tool, input.arguments)), null, 1)
        )
        return {
          result: truncateAtCodePoint(text, TOOL_RESULT_CHARACTERS, ''),
          truncated: text.length > TOOL_RESULT_CHARACTERS,
        }
      },
      'setup_call'
    )
  },
})

async function runTrial(
  context: OrganizationMembershipContext,
  sourceId: string,
  setup: CustomSearchSetup,
  queries: readonly string[],
  surface?: 'setup_call'
) {
  return withOwnAccount(
    context,
    sourceId,
    async (session, signal) => {
      const issues = checkSearchSetup(setup, await readToolsOf(session, sourceId))
      if (issues.length) throw new OrchestrationError('validation', issues.join('\n'))
      return trySearchSetup({ setup, queries, call: session.call, signal })
    },
    surface
  )
}

/** Tries a draft without saving it, or the saved setup when no draft is given. */
// audit-exempt: calls only read tools with the admin's own account; it can only clear a stale warning
export const tryCustomSourceSearch = defineOrganizationAccountsUseCase({
  operation: customSourceSearchOperations.try,
  async execute({
    input,
    context,
    principal,
  }: Execution<SourceInput & { setup?: CustomSearchSetup; queries: string[] }>) {
    await admitContent(principal, [])
    const source = await loadCustomSource(context.organizationId, input.sourceId)
    const setup = input.setup ?? savedSetup(source)
    if (!setup) throw new OrchestrationError('validation', 'Search is not set up for this source')
    /** Nobody approved a draft's calls, so it cannot make ones the admin wants to be asked about. */
    const trial = await runTrial(
      context,
      source.id,
      setup,
      input.queries,
      input.setup ? 'setup_call' : undefined
    )
    if (!input.setup && trial.passes && source.searchSetupBrokenReason)
      await db
        .update(organizationMcpSource)
        .set({ searchSetupBrokenAt: null, searchSetupBrokenReason: null })
        .where(
          and(
            eq(organizationMcpSource.id, source.id),
            eq(organizationMcpSource.searchSetupRevision, source.searchSetupRevision)
          )
        )
    return trial
  },
})

/** Saves a setup only once it works on the admin's account; otherwise the saved one stays. */
export const saveCustomSourceSearch = defineOrganizationAccountsUseCase({
  operation: customSourceSearchOperations.save,
  async execute({
    input,
    context,
    principal,
  }: Execution<
    SourceInput & { setup: CustomSearchSetup; queries: string[]; expectedRevision: number }
  >) {
    await admitContent(principal, [])
    const before = await loadCustomSource(context.organizationId, input.sourceId)
    const trial = await runTrial(context, before.id, input.setup, input.queries)
    if (!trial.passes)
      return { saved: false, revision: before.searchSetupRevision, trial, source: before }
    return withLockedCustomSource(
      context.organizationId,
      context.userId,
      input.sourceId,
      async (tx, source) => {
        if (source.oauthConfigVersion !== before.oauthConfigVersion)
          throw new OrchestrationError(
            'conflict',
            'The connection changed while Search was being tried. Try again.'
          )
        return {
          saved: true,
          revision: await saveSearchSetup(tx, source, input.expectedRevision, input.setup),
          trial,
          source,
        }
      }
    )
  },
  projectAudit: ({ saved, source }) =>
    saved
      ? auditCustomSource(source, `Changed how Search uses the custom source ${source.name}`)
      : null,
})

export const removeCustomSourceSearch = defineOrganizationAccountsUseCase({
  operation: customSourceSearchOperations.remove,
  execute: ({ input, context }: Execution<SourceInput & { expectedRevision: number }>) =>
    withLockedCustomSource(
      context.organizationId,
      context.userId,
      input.sourceId,
      async (tx, source) => ({
        revision: await saveSearchSetup(tx, source, input.expectedRevision, null),
        source,
      })
    ),
  projectAudit: ({ source }) =>
    auditCustomSource(source, `Stopped Search from using the custom source ${source.name}`),
})
