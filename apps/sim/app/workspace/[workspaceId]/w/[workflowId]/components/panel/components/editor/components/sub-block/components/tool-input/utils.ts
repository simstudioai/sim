import type { StoredTool } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/tool-input/types'
import { isCoreAgentToolBlock } from '@/blocks/agent-tools'
import type { BlockConfig } from '@/blocks/types'
import { resolveModelProviderId } from '@/blocks/utils'
import { supportsToolUsageControl } from '@/providers/models'

/**
 * Checks whether a registered block should appear in the agent tool picker.
 *
 * The `hideFromToolbar` guard is what keeps older versions out: superseded
 * blocks carry it statically, and `getAllBlocks()` projects unrevealed
 * `preview` blocks into clones that carry it too.
 */
export function isAgentToolBlock(
  block: Pick<BlockConfig, 'category' | 'hideFromToolbar' | 'type'>
): boolean {
  if (block.hideFromToolbar) return false
  if (block.category === 'tools') return true
  return isCoreAgentToolBlock(block)
}

/**
 * Checks if an MCP tool is already selected.
 */
export function isMcpToolAlreadySelected(selectedTools: StoredTool[], mcpToolId: string): boolean {
  return selectedTools.some((tool) => tool.type === 'mcp' && tool.toolId === mcpToolId)
}

/**
 * Checks if a custom tool is already selected.
 */
export function isCustomToolAlreadySelected(
  selectedTools: StoredTool[],
  customToolId: string
): boolean {
  return selectedTools.some(
    (tool) => tool.type === 'custom-tool' && tool.customToolId === customToolId
  )
}

/**
 * Checks if a workflow is already selected.
 */
export function isWorkflowAlreadySelected(
  selectedTools: StoredTool[],
  workflowId: string
): boolean {
  return selectedTools.some(
    (tool) => tool.type === 'workflow_input' && tool.params?.workflowId === workflowId
  )
}

/**
 * Whether the tool picker offers the per-tool usage control (auto, force, none) for the
 * block's model. Sim Chat always does; any other block asks its model's provider.
 */
export function supportsToolUsageControlForModel(blockType: string, model: string): boolean {
  if (blockType === 'mothership') return true
  if (!model) return false
  return supportsToolUsageControl(resolveModelProviderId(model))
}
