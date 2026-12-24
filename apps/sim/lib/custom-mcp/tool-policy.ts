import type { ManagedMcpToolSnapshot, organizationMcpTool } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { sortObjectKeysDeep } from '@sim/utils/object'
import type { AssistantToolPermissions, AssistantToolPolicy } from '@/lib/assistant-actions/types'

/** An admin's decision about a tool, once one has been made. */
export interface SortedCustomMcpTool {
  name: string
  effect: 'read' | 'write'
  defaultPolicy: AssistantToolPolicy
  revision: number
  definitionHash: string
  declaredReadOnly: boolean | null
}

/** Names the source wherever a built-in source is named by its connector type. */
export function customMcpSourceKey(sourceId: string) {
  return `custom_mcp:${sourceId}`
}

/** The key a person's setting for the tool is saved under, beside built-in tool ids. */
export function customMcpToolKey(sourceId: string, toolName: string) {
  return `${customMcpSourceKey(sourceId)}:${toolName}`
}

/** Covers what decides how a tool is called and what it returns, independent of object key order. */
export function customMcpDefinitionHash(tool: ManagedMcpToolSnapshot) {
  return sha256Hex(
    JSON.stringify(
      sortObjectKeysDeep({
        description: tool.description ?? null,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema ?? null,
      })
    )
  )
}

export function sortedCustomMcpTool(
  row: typeof organizationMcpTool.$inferSelect
): SortedCustomMcpTool | null {
  const { name, effect, defaultPolicy, revision, definitionHash, declaredReadOnly } = row
  if (!effect || !defaultPolicy || !definitionHash) return null
  return { name, effect, defaultPolicy, revision, definitionHash, declaredReadOnly }
}

/** A read tool stays off while the server says it can write, unless it said so when it was sorted. */
export function needsNewDecision(tool: SortedCustomMcpTool, current: ManagedMcpToolSnapshot) {
  return (
    tool.effect === 'read' && current.declaredReadOnly === false && tool.declaredReadOnly !== false
  )
}

/**
 * The person's own setting over the admin's default. An admin's Block always wins, and a person's
 * Block outlives any change. Every other saved setting returns to Ask once the admin changes the
 * decision, and an Allow on a write tool also does once the server changes the tool.
 */
export function resolveCustomMcpToolPolicy(
  tool: SortedCustomMcpTool,
  current: ManagedMcpToolSnapshot,
  override: AssistantToolPermissions['overrides'][string] | undefined
): AssistantToolPolicy {
  if (tool.defaultPolicy === 'block' || override?.policy === 'block') return 'block'
  if (override && override.version !== tool.revision) return 'ask'
  const policy = override?.policy ?? tool.defaultPolicy
  if (policy !== 'allow' || tool.effect === 'read') return policy
  const allowedFor = override ? override.definitionHash : tool.definitionHash
  return allowedFor === customMcpDefinitionHash(current) ? 'allow' : 'ask'
}
