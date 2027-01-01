import { useEffect, useMemo, useState } from 'react'
import { formatElapsed } from '@sim/utils/formatting'
import { PrepareFileEdit, Wait as WaitTool } from '@/lib/mothership/generated/tool-catalog-v1'
import {
  getToolInProgressTitle,
  getToolStatusDisplayTitle,
  getWaitCountdownTitle,
} from '@/lib/mothership/tools/display'
import { extractStreamingStringArgument } from '@/lib/mothership/tools/streaming-args'
import type { ToolCallData } from '@/app/workspace/[workspaceId]/home/types'

/**
 * How often the countdown re-reads the clock. Comfortably under a second so
 * the displayed number turns over close to when it actually should, rather
 * than drifting by most of a second against an interval that started late.
 */
const COUNTDOWN_TICK_MS = 250

/**
 * How long a call runs before its row shows the time spent. Long enough that quick calls never
 * show it, short enough that a long one (a script, a workflow run) never looks hung.
 */
const ELAPSED_SHOWN_AFTER_MS = 10_000

/** Present participle for each `prepare_file_edit` operation, read from the streaming args. */
const FILE_EDIT_VERBS: Readonly<Record<string, string>> = {
  create: 'Creating',
  append: 'Adding',
  patch: 'Editing',
  update: 'Writing',
  rename: 'Renaming',
  delete: 'Deleting',
}

/**
 * Milliseconds elapsed since the call started, while `active`.
 *
 * Anchors to `startedAt` so a row that mounts partway through a pause resumes
 * mid-countdown instead of restarting; falls back to activation time when the
 * caller has no start to give.
 */
function useElapsedMs(
  active: boolean,
  startedAt: number | undefined,
  toolCallId: string | undefined
): number {
  const [sample, setSample] = useState({ toolCallId, elapsedMs: 0 })

  useEffect(() => {
    if (!active) return
    const anchor = startedAt ?? Date.now()
    const tick = () => setSample({ toolCallId, elapsedMs: Date.now() - anchor })
    tick()
    const interval = setInterval(tick, COUNTDOWN_TICK_MS)
    return () => clearInterval(interval)
  }, [active, startedAt, toolCallId])

  return active && sample.toolCallId === toolCallId ? sample.elapsedMs : 0
}

/**
 * A `prepare_file_edit` title read live from its streaming arguments, before
 * the parsed title exists; that path bypasses the completed-title rewrite in
 * `toToolData`, so the status-aware title applies it on success.
 */
function getLiveFileEditTitle(toolName?: string, streamingArgs?: string): string | null {
  if (toolName !== PrepareFileEdit.id || !streamingArgs) return null
  const title = extractStreamingStringArgument(streamingArgs, 'title')
  if (!title) return null
  const operation = extractStreamingStringArgument(streamingArgs, 'operation') ?? ''
  const verb = Object.hasOwn(FILE_EDIT_VERBS, operation) ? FILE_EDIT_VERBS[operation] : 'Writing'
  return `${verb} ${title}`
}

export type ToolCallTitleInput = Pick<
  ToolCallData,
  'toolName' | 'displayTitle' | 'activityDescription' | 'status' | 'params' | 'streamingArgs'
> & {
  toolCallId?: string
  startedAt?: number
}

export interface ToolCallTitle {
  /** The call's status-aware title, as its own row shows it. */
  label: string
  /** The call described as work in progress, as an open header shows it. */
  activeLabel: string
}

/**
 * The titles of one call, shared by its row and by any header that names it:
 * a running `wait` counts down, any other call that has run a while shows how
 * long, a streaming file edit names its file, and a model description replaces
 * the generic title.
 */
export function useToolCallTitle(tool: ToolCallTitleInput | undefined): ToolCallTitle | undefined {
  const toolName = tool?.toolName
  const streamingArgs = tool?.streamingArgs
  const liveFileEditTitle = useMemo(
    () => getLiveFileEditTitle(toolName, streamingArgs),
    [toolName, streamingArgs]
  )
  const isRunning = tool?.status === 'executing'
  const isCountingDown = isRunning && toolName === WaitTool.id
  // Only from the call's own start: a row with none would count from whenever it mounted.
  const isTiming = isCountingDown || (isRunning && tool?.startedAt !== undefined)
  const elapsedMs = useElapsedMs(isTiming, tool?.startedAt, tool?.toolCallId)
  if (!tool) return undefined
  const liveTitle = isCountingDown
    ? getWaitCountdownTitle(tool.params, elapsedMs)
    : liveFileEditTitle || tool.displayTitle
  const description = isCountingDown ? undefined : tool.activityDescription
  const elapsed =
    isTiming && !isCountingDown && elapsedMs >= ELAPSED_SHOWN_AFTER_MS
      ? ` · ${formatElapsed(elapsedMs)}`
      : ''
  return {
    label: getToolStatusDisplayTitle(liveTitle, tool.status, tool.toolName, description) + elapsed,
    activeLabel:
      getToolInProgressTitle(liveTitle, tool.status, tool.toolName, description) + elapsed,
  }
}
