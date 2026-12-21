import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import { Terminal as TerminalTool } from '@/lib/mothership/generated/tool-catalog-v1'
import { type ToolCallData, ToolCallStatus } from '@/app/workspace/[workspaceId]/home/types'

/** A permission decision, terminal handoff or wait for the user must stay reachable while an agent is waiting. */
export function needsToolInput(tool: ToolCallData): boolean {
  return (
    tool.status === ToolCallStatus.awaiting_approval ||
    (tool.status === ToolCallStatus.executing &&
      (tool.toolName === WAIT_FOR_USER_TOOL ||
        (tool.toolName === TerminalTool.id && tool.params?.operation === 'handoff')))
  )
}

/** Attention changes must never wait for the activity header's cosmetic cadence. */
export function getActivityAttentionKey(tools: ToolCallData[]): string {
  return tools
    .filter(
      (tool) =>
        (tool.status !== ToolCallStatus.executing && tool.status !== ToolCallStatus.success) ||
        needsToolInput(tool)
    )
    .map((tool) => `${tool.id}:${tool.status}`)
    .join('|')
}
