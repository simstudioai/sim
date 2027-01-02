import { type ReactNode, useMemo } from 'react'
import { OverflowText } from '@sim/emcn'
import { isPlainRecord } from '@sim/utils/object'
import { AssistantActionReviewStatus } from '@/components/assistant-actions'
import { ActivityStatus, type ActivityStatusProps } from '@/components/ui/activity-status'
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import {
  CallIntegrationTool,
  Read as ReadTool,
  Terminal as TerminalTool,
} from '@/lib/mothership/generated/tool-catalog-v1'
import { getReadTargetBlock } from '@/lib/mothership/tools/client/read-block'
import { extractStreamingStringArgument } from '@/lib/mothership/tools/streaming-args'
import { waitForUserReason } from '@/lib/mothership/tools/wait-for-user'
import { useToolCallTitle } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/tool-call-title'
import { isBrowserTakeoverRecap } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/tool-interactions'
import { ToolPermissionCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/tool-permission-card'
import {
  TerminalHandoffCard,
  WaitForUserCard,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/wait-for-user-card'
import { InteractionCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/interaction-card'
import {
  getToolIcon,
  resolveToolDisplayState,
} from '@/app/workspace/[workspaceId]/home/components/message-content/utils'
import type { ToolCallData, ToolCallStatus } from '@/app/workspace/[workspaceId]/home/types'
import { BrandIcon } from '@/blocks/brand-icon'
import { useCustomBlockOverlayVersion } from '@/blocks/custom/client-overlay'
import { getBlockDisplayByToolId } from '@/blocks/tool-blocks'
import { getToolMetadata } from '@/tools/metadata'

export interface ToolCallItemProps {
  toolName: string
  displayTitle: string
  activityDescription?: string
  status: ToolCallStatus
  params?: Record<string, unknown>
  result?: ToolCallData['result']
  streamingArgs?: string
  /** Required for a gated row: the permission decision is posted against it. */
  toolCallId?: string
  /** When the call started, used to count down a running `wait`. */
  startedAt?: number
  /** Projects one computed status into a header and history without duplicating tool state. */
  renderStatus?: (status: ToolActivityPresentation) => ReactNode
}

interface ToolActivityPresentation extends ActivityStatusProps {
  /** Keep the action in progress while its containing activity group remains open. */
  activeLabel: string
}

function stringParam(params: Record<string, unknown> | undefined, key: string): string {
  const value = params?.[key]
  return typeof value === 'string' ? value : ''
}

interface BrowserTakeoverRecapProps {
  reason: string
  output: unknown
}

/** A finished browser takeover from an older chat: the agent's reason and how the user answered. */
function BrowserTakeoverRecap({ reason, output }: BrowserTakeoverRecapProps) {
  const instruction = isPlainRecord(output) ? output.userInstruction : undefined
  const answer = typeof instruction === 'string' && instruction.trim() ? instruction.trim() : 'Done'
  return (
    <InteractionCard
      title={reason.trim() || 'Waiting for you in the browser'}
      actions={
        <OverflowText label={answer} className='max-w-[50%] text-sm text-[var(--text-muted)]' />
      }
    >
      {null}
    </InteractionCard>
  )
}

/** Reads a field out of the terminal tool's nested `args` object. */
function nestedStringParam(params: Record<string, unknown> | undefined, key: string): string {
  const args = params?.args
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ''
  const value = (args as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : ''
}

/**
 * Inline tool activity: shimmer while executing, a
 * static label once terminal. For `workspace_file` the title is derived live
 * from the streaming args; because that path bypasses the completed-title
 * rewrite in `toToolData`, the past-tense flip is applied here on success.
 * A `read` of a block or integration schema shows the block's brand icon
 * inline next to its display name (e.g. the Gmail logo before "Read Gmail").
 * The status-aware rewrite is repeated at this final rendering boundary so
 * live, replayed, and directly-constructed rows cannot bypass completed verbs.
 * Rows are history and never shimmer; the lane decides which header is live.
 */
export function ToolCallItem({
  toolName,
  displayTitle,
  activityDescription,
  status,
  params,
  result,
  streamingArgs,
  toolCallId,
  startedAt,
  renderStatus,
}: ToolCallItemProps) {
  useCustomBlockOverlayVersion()
  const readPath = params?.path
  const readBlock =
    toolName === ReadTool.id && typeof readPath === 'string'
      ? getReadTargetBlock(readPath)
      : undefined

  // Like read's VFS-target resolution above, the gateway uses its exact
  // discovered toolId only as a deterministic registry lookup. This renders
  // the real integration brand while the worker validates/resolves the operation.
  const gatewayBlock = useMemo(() => {
    if (toolName !== CallIntegrationTool.id) return undefined
    const toolId = params?.toolId ?? extractStreamingStringArgument(streamingArgs, 'toolId')
    return typeof toolId === 'string' ? getBlockDisplayByToolId(toolId) : undefined
  }, [toolName, params, streamingArgs])

  const displayState = resolveToolDisplayState(status)
  const isExecuting = displayState === 'spinner'

  const { label: title, activeLabel } = useToolCallTitle({
    toolCallId,
    toolName,
    displayTitle,
    activityDescription,
    status,
    params,
    streamingArgs,
    startedAt,
  }) ?? { label: displayTitle, activeLabel: displayTitle }

  // A terminal handoff shows the same waiting card as `wait_for_user`: the row
  // would otherwise spin with nothing saying the shell is blocked on the user.
  const isTerminalHandoff =
    toolName === TerminalTool.id &&
    stringParam(params, 'operation') === 'handoff' &&
    (isExecuting || status === 'success')

  const BlockIcon = (readBlock ?? gatewayBlock ?? getBlockDisplayByToolId(toolName))?.icon
  const ToolIcon = getToolIcon(toolName)

  if (displayState === 'awaiting_approval' && toolCallId) {
    const fallback = (
      <ToolPermissionCard
        toolCallId={toolCallId}
        toolName={toolName}
        displayTitle={title}
        params={params}
      />
    )
    return getToolMetadata(toolName)?.assistant ? (
      <AssistantActionReviewStatus toolCallId={toolCallId} title={title} fallback={fallback} />
    ) : (
      fallback
    )
  }

  if (toolName === WAIT_FOR_USER_TOOL && toolCallId && (isExecuting || status === 'success')) {
    return (
      <WaitForUserCard
        toolCallId={toolCallId}
        reason={waitForUserReason(params)}
        waiting={isExecuting}
        output={result?.output}
      />
    )
  }

  if (isBrowserTakeoverRecap({ toolName, status })) {
    return <BrowserTakeoverRecap reason={stringParam(params, 'reason')} output={result?.output} />
  }

  if (isTerminalHandoff) {
    return (
      <TerminalHandoffCard
        terminalId={nestedStringParam(params, 'terminalId')}
        reason={nestedStringParam(params, 'reason')}
        waiting={isExecuting}
      />
    )
  }

  const activity: ToolActivityPresentation = {
    label: title,
    activeLabel,
    isActive: false,
    icon: BlockIcon ? (
      <BrandIcon icon={BlockIcon} className='size-full' />
    ) : (
      <ToolIcon className='size-full' />
    ),
  }
  const fallback = renderStatus ? renderStatus(activity) : <ActivityStatus {...activity} />
  return toolCallId && getToolMetadata(toolName)?.assistant ? (
    <AssistantActionReviewStatus
      toolCallId={toolCallId}
      title={title}
      awaitingApproval={false}
      fallback={fallback}
    />
  ) : (
    fallback
  )
}
