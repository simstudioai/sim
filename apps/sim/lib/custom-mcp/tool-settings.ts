import { db } from '@sim/db'
import { credential, type ManagedMcpToolSnapshot } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { compareStrings } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import { ASSISTANT_TOOL_DESCRIPTION_MAX_CHARS } from '@/lib/assistant-actions/limits'
import type {
  AssistantToolPermissionChange,
  AssistantToolPermissions,
  AssistantToolPermissionScope,
  AssistantToolPolicy,
} from '@/lib/assistant-actions/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { loadCustomMcpAccount, loadSortedCustomMcpTools } from '@/lib/custom-mcp/account'
import {
  customMcpDefinitionHash,
  customMcpSourceKey,
  customMcpToolKey,
  needsNewDecision,
  resolveCustomMcpToolPolicy,
  type SortedCustomMcpTool,
} from '@/lib/custom-mcp/tool-policy'
import type { DbOrTx } from '@/lib/db/types'
import { capabilityDeniedBy } from '@/lib/permission-groups/capability-assertions'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

interface CustomMcpToolSetting {
  toolId: string
  decision: SortedCustomMcpTool
  current: ManagedMcpToolSnapshot
}

/** A custom source account and the added tools it had when last listed; null for other accounts. */
export async function loadCustomMcpToolSettings(
  scope: AssistantToolPermissionScope,
  executor?: DbOrTx
) {
  const loaded = await loadCustomMcpAccount(scope, executor)
  if (!loaded) return null
  const [listed] = await (executor ?? db)
    .select({ tools: credential.mcpTools })
    .from(credential)
    .where(eq(credential.id, loaded.credentialId))
  const sorted = await loadSortedCustomMcpTools(loaded.sourceId, executor)
  const config = await getUserPermissionConfigForOrganization(
    scope.organizationId,
    scope.userId,
    executor
  )
  const tools: CustomMcpToolSetting[] = (listed?.tools ?? []).flatMap((current) => {
    const decision = sorted.get(current.name)
    return decision && !needsNewDecision(decision, current)
      ? [{ toolId: customMcpToolKey(loaded.sourceId, current.name), decision, current }]
      : []
  })
  return {
    account: {
      credentialId: loaded.credentialId,
      displayName: loaded.displayName,
      providerId: customMcpSourceKey(loaded.sourceId),
      status: loaded.status,
      active: loaded.sourceOn && loaded.connected,
      customSource: { name: loaded.sourceName, iconUrl: loaded.sourceIconUrl },
    },
    connection: {
      serverId: loaded.serverId,
      oauthConfigVersion: loaded.oauthConfigVersion,
      grantedAt: loaded.grantedAt?.toISOString() ?? null,
    },
    tools,
    toolsVersion: sha256Hex(
      JSON.stringify(
        [...tools]
          .sort((left, right) => compareStrings(left.toolId, right.toolId))
          .map(({ toolId, decision, current }) => [
            toolId,
            decision.revision,
            customMcpDefinitionHash(current),
          ])
      )
    ),
    canAutoApprove: !capabilityDeniedBy('copilot.tool_auto_approval', config),
  }
}

export function presentCustomMcpTools(
  tools: readonly CustomMcpToolSetting[],
  permissions: AssistantToolPermissions
) {
  return tools.map(({ toolId, decision, current }) => ({
    toolId,
    name: decision.name,
    description: (current.description ?? '').slice(0, ASSISTANT_TOOL_DESCRIPTION_MAX_CHARS),
    effect: decision.effect,
    version: decision.revision,
    policy: resolveCustomMcpToolPolicy(decision, current, permissions.overrides[toolId]),
    inherited: permissions.overrides[toolId] === undefined,
  }))
}

function savedSetting({ decision, current }: CustomMcpToolSetting, policy: AssistantToolPolicy) {
  return {
    version: decision.revision,
    policy,
    ...(policy === 'allow' && decision.effect === 'write'
      ? { definitionHash: customMcpDefinitionHash(current) }
      : {}),
  }
}

/**
 * A group change saves one setting per tool. The row's group policies stay unused for a custom
 * source, because they would also cover tools an admin adds later.
 */
export function changeCustomMcpToolSettings(
  tools: readonly CustomMcpToolSetting[],
  permissions: AssistantToolPermissions,
  change: AssistantToolPermissionChange
): AssistantToolPermissions['overrides'] {
  const overrides = { ...permissions.overrides }
  if (change.kind === 'group') {
    for (const tool of tools)
      if (tool.decision.effect === change.effect)
        overrides[tool.toolId] = savedSetting(tool, change.policy)
    return overrides
  }
  const tool = tools.find((entry) => entry.toolId === change.toolId)
  if (!tool)
    throw new OrchestrationError('validation', 'This tool is unavailable for this account.')
  if (change.policy === null) {
    delete overrides[change.toolId]
    return overrides
  }
  overrides[change.toolId] = savedSetting(tool, change.policy)
  return overrides
}
