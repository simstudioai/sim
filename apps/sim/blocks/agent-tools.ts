import { stripVersionSuffix } from '@sim/utils/string'
import type { BlockConfig } from '@/blocks/types'

/**
 * Core blocks the agent tool picker offers even though they are not
 * `category: 'tools'`. Stored as BASE types and matched after stripping the
 * `_vN` suffix, so a new version never has to be re-listed here.
 */
const CORE_AGENT_TOOL_TYPES = new Set([
  'api',
  'webhook_request',
  'workflow',
  'workflow_input',
  'knowledge',
  'function',
  'table',
  'file',
])

/**
 * Checks whether a block is one of the platform's core agent tools, which the
 * picker lists under "Built-in Tools" rather than "Integrations" and the
 * workflow source catalog marks `agentTool`.
 */
export function isCoreAgentToolBlock(block: Pick<BlockConfig, 'type'>): boolean {
  return CORE_AGENT_TOOL_TYPES.has(stripVersionSuffix(block.type))
}
