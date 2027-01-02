import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import { Terminal as TerminalTool } from '@/lib/mothership/generated/tool-catalog-v1'
import { RETIRED_BROWSER_REQUEST_TAKEOVER_ID } from '@/lib/mothership/tools/retired-tools'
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

/**
 * A browser takeover from a chat saved before the tool was retired, recapped as the finished card it
 * was: it stands in the transcript like the interaction it replaced, never folded into a run.
 */
export function isBrowserTakeoverRecap(tool: Pick<ToolCallData, 'toolName' | 'status'>): boolean {
  return (
    tool.toolName === RETIRED_BROWSER_REQUEST_TAKEOVER_ID && tool.status === ToolCallStatus.success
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
