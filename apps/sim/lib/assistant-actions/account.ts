import { loadAssistantAccount } from '@/lib/assistant-actions/tool-permissions'
import type { AssistantToolPermissionScope } from '@/lib/assistant-actions/types'
import { loadCustomMcpAccount } from '@/lib/custom-mcp/account'
import { customMcpSourceKey } from '@/lib/custom-mcp/tool-policy'

/** The account an action's review and receipt name, which may since have been disconnected. */
export async function loadAssistantActionAccount(scope: AssistantToolPermissionScope) {
  const builtIn = await loadAssistantAccount(scope)
  if (builtIn) {
    const { credentialId, displayName, providerId, active } = builtIn
    return { credentialId, displayName, providerId, active }
  }
  const account = await loadCustomMcpAccount(scope)
  if (!account) return null
  return {
    credentialId: account.credentialId,
    displayName: account.displayName,
    providerId: customMcpSourceKey(account.sourceId),
    active: account.sourceOn && account.connected,
    customSource: { name: account.sourceName, iconUrl: account.sourceIconUrl },
  }
}
