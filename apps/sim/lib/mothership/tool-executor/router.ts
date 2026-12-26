import { BROWSER_TOOL_OBSERVES_ONLY, isBrowserToolName } from '@sim/browser-protocol'
import {
  cliRequestRequiresApproval,
  serviceActionRequiresApproval,
} from '@/lib/mothership/agent-cli/approval'
import { TOOL_CATALOG, type ToolCatalogEntry } from '@/lib/mothership/generated/tool-catalog-v1'

function isToolInCatalog(toolId: string): boolean {
  return toolId in TOOL_CATALOG
}

export function getToolEntry(toolId: string): ToolCatalogEntry | undefined {
  return TOOL_CATALOG[toolId]
}

export function isSimExecuted(toolId: string): boolean {
  return getToolEntry(toolId)?.route === 'sim'
}

export function isClientExecuted(toolId: string): boolean {
  return getToolEntry(toolId)?.route === 'client'
}

export function isKnownTool(toolId: string): boolean {
  return isToolInCatalog(toolId)
}

/**
 * Whether a call must wait for the user's approval.
 *
 * Declared in the mothership tool catalog, which the worker carries but never enforces,
 * except for browser tools: Sim owns their split between acting on a page and
 * only observing it. One that acts does so as the user, in a browser signed in
 * to their accounts, so it is gated like a terminal command. Reading the split
 * from `BROWSER_TOOL_OBSERVES_ONLY` gates a browser tool added later by default.
 * `sim_cli` has no entry: each call answers for the command its arguments would run.
 */
export function toolRequiresApproval(toolId: string, args?: Record<string, unknown>): boolean {
  if (isBrowserToolName(toolId)) return !BROWSER_TOOL_OBSERVES_ONLY[toolId]
  if (toolId === 'sim_cli') return cliRequestRequiresApproval(args?.request)
  return (
    getToolEntry(toolId)?.requiresApproval === true || serviceActionRequiresApproval(toolId, args)
  )
}
