import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import {
  type CustomSearchProblem,
  customSearchSetupSchema,
} from '@/lib/api/contracts/custom-search-setup'
import type { ResourceOwner } from '@/lib/core/resource-scope'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import {
  type CustomMcpAccount,
  listSearchableCustomMcpAccounts,
  loadCustomMcpAccount,
  reportBrokenSearchSetup,
} from '@/lib/custom-mcp/account'
import { readCustomSource, searchCustomSource } from '@/lib/custom-mcp/search-engine'
import { openCustomMcpSearchSession } from '@/lib/custom-mcp/search-session'
import type { LiveAccountSession } from '@/lib/knowledge/live/account-session'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { defaultLiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import type { CustomLiveAccount, NativeDocument } from '@/lib/knowledge/live/types'

const logger = createLogger('CustomSourceSession')

/** Ends slow searches before the account's own deadline, so finished ones are still returned. */
const SEARCH_DEADLINE_MS = 9000

/** The account as Search uses it; null while its source is off or has no setup Search can read. */
function toLiveAccount(account: CustomMcpAccount): CustomLiveAccount | null {
  if (!account.sourceOn || !account.searchSetup) return null
  const setup = customSearchSetupSchema.safeParse(account.searchSetup)
  if (!setup.success) {
    logger.error('Saved Search setup is unreadable', { sourceId: account.sourceId })
    return null
  }
  return {
    id: account.credentialId,
    provider: `custom_mcp:${account.sourceId}`,
    providerId: CUSTOM_MCP_CONNECTOR_ID,
    displayName: account.sourceName,
    type: 'custom_mcp',
    scopes: [],
    customSource: {
      id: account.sourceId,
      name: account.sourceName,
      setup: setup.data,
      setupRevision: account.searchSetupRevision,
      connected: account.connected,
      binding: sha256Hex(
        JSON.stringify([
          account.searchSetupRevision,
          account.oauthConfigVersion,
          account.grantedAt?.toISOString() ?? null,
        ])
      ),
    },
  }
}

/** The person's own accounts with the custom sources an admin turned on and set up for Search. */
export async function listCustomSearchAccounts(
  organizationId: string,
  userId: string
): Promise<CustomLiveAccount[]> {
  const accounts = await listSearchableCustomMcpAccounts(organizationId, userId)
  return accounts.map(toLiveAccount).filter((account) => account !== null)
}

/**
 * Searches and reads one custom source as the person. The source applies its own permissions to
 * their sign-in, and every call passes the check in `runCustomMcpCall`, so there is no Search
 * policy to apply; a reference only has to come from this connection and this setup.
 */
export async function openCustomSourceSession(input: {
  owner: ResourceOwner
  userId: string
  account: CustomLiveAccount
  signal: AbortSignal
  searches?: number
}): Promise<LiveAccountSession> {
  const { userId, account, signal } = input
  const { setup, setupRevision, binding, id: sourceId } = account.customSource
  const scope = resourceScopeFromOwner(input.owner)
  if (scope.kind !== 'organization')
    throw new NativeSearchError('unavailable', 'This source is only in organization Search.')
  if (!account.customSource.connected)
    throw new NativeSearchError('reconnect', `Reconnect your ${account.displayName} account.`)
  const session = await openCustomMcpSearchSession({
    organizationId: scope.organizationId,
    userId,
    credentialId: account.id,
    surface: 'search',
    signal,
    searches: input.searches,
  })
  const reports: Promise<void>[] = []
  const onProblem = (problem: CustomSearchProblem) => {
    reports.push(
      reportBrokenSearchSetup(sourceId, setupRevision, problem).catch((error: unknown) => {
        logger.error('Could not record that a Search setup stopped working', { sourceId, error })
      })
    )
  }
  const bind = (document: NativeDocument): NativeDocument => ({
    ...document,
    connectionBinding: binding,
  })
  return {
    policy: defaultLiveSearchPolicy(),
    servicePartial: false,
    verifySharesPreviewBudget: false,
    async close() {
      await session.close()
      await Promise.all(reports)
    },
    async search(search) {
      const page = await searchCustomSource({
        setup,
        call: session.call,
        search,
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(SEARCH_DEADLINE_MS),
          ...(search.signal ? [search.signal] : []),
        ]),
        onProblem,
      })
      return { ...page, documents: page.documents.map(bind) }
    },
    async activity() {
      throw new NativeSearchError('unavailable', 'This source does not report activity.')
    },
    verify: async (document) => document.connectionBinding === binding,
    read: async (reference) =>
      bind(await readCustomSource({ setup, call: session.call, reference, onProblem })),
    locate: async () => undefined,
    sharesHost: () => false,
    previewText: async () => undefined,
    async verifyCurrent() {
      const loaded = await loadCustomMcpAccount({
        organizationId: scope.organizationId,
        userId,
        credentialId: account.id,
      })
      const current = loaded && toLiveAccount(loaded)
      return current?.customSource.connected === true && current.customSource.binding === binding
    },
  }
}
