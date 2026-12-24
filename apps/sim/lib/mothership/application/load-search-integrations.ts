import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { listOrganizationAccountWorkspaces } from '@/lib/credentials/application/organization-account-workspaces'
import { knowledgeDelegationPolicy } from '@/lib/knowledge/application/authorization'
import { listLiveSearchAccounts } from '@/lib/knowledge/live/application'
import {
  COPILOT_APPLICATION_DELEGATION_TTL_MS,
  createTrustedOrganizationCopilotPrincipal,
} from '@/lib/mothership/auth/application-delegation'
import { authorizeOrganizationChatDelegation } from '@/lib/mothership/chat/organization-chats'

const MAX_INVENTORY_BYTES = 256 * 1024
const logger = createLogger('CopilotSearchIntegrations')
const CONNECTION_GUIDANCE =
  'Offer the exact available target or account action in a terminal <credential> tag to connect or reconnect in chat. Search uses the provider APIs directly. Account inventory alone does not establish permission to search; a provider search must succeed.'
const ACTION_ACCOUNT_IDS_GUIDANCE =
  " For an integration tool call, take an organization account's credentialId only from actionAccounts; the ids under accounts and connections are for Search and connection status."
const WORKSPACE_ACTION_GUIDANCE = `${ACTION_ACCOUNT_IDS_GUIDANCE} An organization account in actionAccounts can be used only in a workspace listed in its workspaceIds; a workspace's own credentials are not limited by this list.`
const WORKSPACE_ACTION_FALLBACK_GUIDANCE = `${ACTION_ACCOUNT_IDS_GUIDANCE} An organization account in actionAccounts can be used only in a workspace whose organization Access settings allow its provider; a workspace's own credentials are not limited by this.`

interface SearchIntegrationsContext {
  userId: string
  /** The turn's `TurnSecretAuthority.userIsActing`. */
  userIsActing: boolean
  organizationId: string
  chatId: string
  messageId: string
  signal?: AbortSignal
  /**
   * Where the turn uses action accounts. An organization agent turn runs integrations in an
   * explicit workspace, so it is offered only enrolled organization accounts that some workspace
   * may use, each with those workspaces, even where the person can't search the source; Assistant
   * uses them at the organization (the default) and follows the source.
   */
  actionAccountScope?: 'organization' | 'workspace'
}

/** Loads the complete current person's Search inventory for one authenticated chat turn. */
export async function loadCopilotSearchIntegrations(
  context: SearchIntegrationsContext
): Promise<string> {
  context.signal?.throwIfAborted()
  const principal = createTrustedOrganizationCopilotPrincipal(
    { ...context, delegationId: context.messageId },
    {
      audience: knowledgeDelegationPolicy.audience,
      ttlMs: COPILOT_APPLICATION_DELEGATION_TTL_MS,
    }
  )
  await authorizeOrganizationChatDelegation.execute({ principal })
  const { listPersonalSearchIntegrations } =
    await import('@/ee/sim-search/application/personal-search-integrations')

  const [inventory, connections, accountWorkspaces] = await Promise.all([
    listLiveSearchAccounts.execute({
      principal,
      input: { organizationId: context.organizationId },
    }),
    listPersonalSearchIntegrations.execute({
      principal,
      input: { organizationId: context.organizationId },
    }),
    context.actionAccountScope === 'workspace'
      ? listOrganizationAccountWorkspaces
          .execute({ principal, input: { organizationId: context.organizationId } })
          .catch((error: unknown) => {
            // Discovery only: without it, the turn is offered no account rather than failing.
            logger.warn('Action account workspaces unavailable', {
              organizationId: context.organizationId,
              error: getErrorMessage(error),
            })
            return new Map<string, string[]>()
          })
      : undefined,
  ])
  context.signal?.throwIfAborted()
  const configured = new Set(connections.configuredAccountIds)
  const actionAccounts = connections.connections.flatMap((connection) =>
    connection.accounts
      .filter((account) =>
        accountWorkspaces ? configured.has(account.credentialId) : account.action !== null
      )
      .map((account) => ({
        credentialId: account.credentialId,
        providerId: connection.providerId,
        displayName: account.displayName,
        status: account.status,
      }))
  )
  const offered: ((typeof actionAccounts)[number] & { workspaceIds?: string[] })[] =
    accountWorkspaces
      ? actionAccounts.flatMap((account) => {
          const workspaceIds = accountWorkspaces.get(account.credentialId)
          return workspaceIds?.length ? [{ ...account, workspaceIds }] : []
        })
      : actionAccounts
  const serialize = (accounts: object[], guidance: string) =>
    JSON.stringify({
      ...inventory,
      connections: connections.connections,
      available: connections.available,
      actionAccounts: accounts,
      connectionGuidance: guidance,
    })
  let result = serialize(
    offered,
    accountWorkspaces ? `${CONNECTION_GUIDANCE}${WORKSPACE_ACTION_GUIDANCE}` : CONNECTION_GUIDANCE
  )
  if (accountWorkspaces && Buffer.byteLength(result) > MAX_INVENTORY_BYTES) {
    // The lists only guide targeting; every use is authorized again.
    logger.warn('Omitting action account workspaces to fit the prompt size limit', {
      organizationId: context.organizationId,
    })
    result = serialize(
      offered.map(({ workspaceIds, ...account }) => account),
      `${CONNECTION_GUIDANCE}${WORKSPACE_ACTION_FALLBACK_GUIDANCE}`
    )
  }
  if (Buffer.byteLength(result) > MAX_INVENTORY_BYTES)
    throw new Error('Search integration inventory exceeds the prompt size limit')
  return result
}
