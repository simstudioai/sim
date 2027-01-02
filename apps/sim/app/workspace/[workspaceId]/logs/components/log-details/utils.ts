import type React from 'react'
import { perceivedBrightness } from '@sim/utils/color'
import { formatCount, formatDuration } from '@sim/utils/formatting'
import { AgentSkillsIcon, WorkflowIcon } from '@/components/icons'
import { formatCreditCost } from '@/lib/billing/credits/conversion'
import {
  hasUnhandledError,
  WORKFLOW_ROOT_SPAN_ID,
} from '@/lib/logs/execution/trace-spans/trace-spans'
import type { TraceSpan } from '@/lib/logs/types'
import { LoopTool } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/subflows/loop/loop-config'
import { ParallelTool } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/subflows/parallel/parallel-config'
import { DEFAULT_BLOCK_TILE_COLOR } from '@/blocks/accent'
import { getBlockDisplay } from '@/blocks/display'
import { getBlockDisplayByToolId } from '@/blocks/tool-blocks'
import { PROVIDER_DEFINITIONS } from '@/providers/models'
import { normalizeToolId } from '@/tools/normalize'

/**
 * Extracts the bare tool name from an MCP tool id of the form
 * `mcp-{serverId}-{toolName}`. Returns null when the id is not MCP-shaped.
 * Kept local to avoid importing from `@/lib/mcp/utils`, which pulls in
 * `next/server` and breaks client bundles.
 */
function tryParseMcpToolName(toolId: string): string | null {
  if (!toolId.startsWith('mcp-')) return null
  const parts = toolId.split('-')
  if (parts.length < 3) return null
  const toolName = parts.slice(2).join('-')
  return toolName.length > 0 ? toolName : null
}

interface BlockIconAndColor {
  icon: React.ComponentType<{ className?: string }> | null
  bgColor: string
}

export function isIterationType(type: string): boolean {
  const lower = type?.toLowerCase() || ''
  return lower === 'loop-iteration' || lower === 'parallel-iteration'
}

export function hasErrorInTree(span: TraceSpan): boolean {
  if (span.status === 'error') return true
  if (span.children?.length) return span.children.some(hasErrorInTree)
  if (span.toolCalls?.length) return span.toolCalls.some((tc) => tc.error)
  return false
}

export function hasUnhandledErrorInTree(span: TraceSpan): boolean {
  return hasUnhandledError(span, { includeToolCalls: true })
}

export function getBlockIconAndColor(
  type: string,
  toolName?: string,
  provider?: string
): BlockIconAndColor {
  const lowerType = type.toLowerCase()
  if (lowerType === 'tool' && toolName) {
    if (tryParseMcpToolName(toolName)) {
      const mcpBlock = getBlockDisplay('mcp')
      if (mcpBlock) return { icon: mcpBlock.icon, bgColor: mcpBlock.bgColor }
    }
    const normalized = normalizeToolId(toolName)
    if (normalized === 'load_skill') return { icon: AgentSkillsIcon, bgColor: '#8B5CF6' }
    const toolBlock = getBlockDisplayByToolId(normalized)
    if (toolBlock) return { icon: toolBlock.icon, bgColor: toolBlock.bgColor }
  }
  if (lowerType === 'loop' || lowerType === 'loop-iteration')
    return { icon: LoopTool.icon, bgColor: LoopTool.bgColor }
  if (lowerType === 'parallel' || lowerType === 'parallel-iteration')
    return { icon: ParallelTool.icon, bgColor: ParallelTool.bgColor }
  if (lowerType === 'workflow')
    return {
      icon: WorkflowIcon,
      bgColor: getBlockDisplay('workflow')?.bgColor ?? DEFAULT_BLOCK_TILE_COLOR,
    }
  if (lowerType === 'model' && provider) {
    const providerDef = PROVIDER_DEFINITIONS[provider]
    if (providerDef?.icon)
      return { icon: providerDef.icon, bgColor: providerDef.color ?? DEFAULT_BLOCK_TILE_COLOR }
  }
  const blockType = lowerType === 'model' ? 'agent' : lowerType
  const blockConfig = getBlockDisplay(blockType)
  if (blockConfig) return { icon: blockConfig.icon, bgColor: blockConfig.bgColor }
  return { icon: null, bgColor: DEFAULT_BLOCK_TILE_COLOR }
}

/**
 * Max YIQ weighted sum (255 × (0.299 + 0.587 + 0.114) × 1000). `perceivedBrightness`
 * is that sum normalized to 0–1, so the original integer cutoffs map exactly to
 * `cutoff / MAX_YIQ_SUM` here.
 */
const MAX_YIQ_SUM = 255_000

/**
 * Near-black bgColors disappear against the dark-mode surface (--bg: #141414).
 * Below the brightness threshold we fall back to the neutral block color used
 * for blocks with no distinct identity; everything brighter passes through.
 */
export function adjustBgForContrast(bgColor: string): string {
  const brightness = perceivedBrightness(bgColor)
  return brightness !== null && brightness < 30_000 / MAX_YIQ_SUM
    ? DEFAULT_BLOCK_TILE_COLOR
    : bgColor
}

export function parseTime(value?: string | number | null): number {
  if (!value) return 0
  const ms = typeof value === 'number' ? value : new Date(value).getTime()
  return Number.isFinite(ms) ? ms : 0
}

export function formatTokenCount(value: number | undefined): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return formatCount(value)
}

export function formatTtft(ms: number | undefined): string | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return undefined
  return formatDuration(ms, { precision: 2 })
}

export function formatTps(
  outputTokens: number | undefined,
  durationMs: number
): string | undefined {
  if (typeof outputTokens !== 'number' || !(outputTokens > 0)) return undefined
  if (!(durationMs > 0)) return undefined
  const tps = Math.round(outputTokens / (durationMs / 1000))
  return tps > 0 ? `${formatCount(tps)} tok/s` : undefined
}

/** A span's name as shown; the synthetic root reads "Run" whatever name it was stored with. */
export function getDisplayName(span: TraceSpan): string {
  if (span.id === WORKFLOW_ROOT_SPAN_ID) return 'Run'
  if (span.type?.toLowerCase() === 'tool') {
    const mcpToolName = tryParseMcpToolName(span.name)
    if (mcpToolName) return mcpToolName
    return normalizeToolId(span.name)
  }
  return span.name
}

export function formatCostAmount(value: number | undefined): string | undefined {
  return formatCreditCost(value, { emptyForZeroOrLess: true })
}
