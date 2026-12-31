import type { BlockVisibilityState } from '@/lib/core/config/block-visibility'
import type { IsToolAllowed } from '@/lib/permission-groups/operation-access'
import { OrganizationBlock } from '@/blocks/blocks/organization'
import { getBlockTypesByToolName } from '@/blocks/registry'
import { BLOCK_REGISTRY } from '@/blocks/registry-maps'
import { isHiddenUnder } from '@/blocks/visibility/context'
import { tools as toolRegistry } from '@/tools/registry'
import type { ExecutableToolConfig } from '@/tools/types'
import { getLatestVersionTools, stripVersionSuffix } from '@/tools/utils'

export interface ExposedIntegrationToolOwner {
  service: string
  blockType: string
  preview?: boolean
}

export interface ExposedIntegrationTool extends ExposedIntegrationToolOwner {
  /**
   * Full registry tool id — also the agent-callable id and the schema `id`
   * field (e.g. gmail_read_v2). No stripping: discovery, the schema id, and the
   * callable id are all this exact value, matching the block's tools.access.
   */
  toolId: string
  config: ExecutableToolConfig
  /** Service directory name, e.g. "gmail". */
  service: string
  /** Operation stem within the service (used for the VFS path filename), e.g. "read". */
  operation: string
  /** Owning block's registry type — the key block-visibility rules gate on. */
  blockType: string
  /** Owning block's static `preview` marker, for the per-viewer filter. */
  preview?: boolean
  /** Every visible block that declares this tool, including preview successors. */
  owners: readonly ExposedIntegrationToolOwner[]
}

let cached: ExposedIntegrationTool[] | null = null

/**
 * Blocks whose tools act on Sim itself rather than a third-party service, by version-stripped
 * type. Chat reaches each of these through a dedicated tool that authorizes through the resource's
 * own use case and applies that lane's safeguards, so none is an integration tool:
 *
 * - `organization`: acts as a workflow run's person under an executor delegation, so it cannot run
 *   outside a workflow; Chat has its native organization tools.
 * - `function`: `run_code` / `run_function`, which keep model-supplied mounts, sandbox sessions and
 *   environment out of the sandbox and record secret provenance.
 * - `workflow`, `workflow_input`: `run_workflow` and its siblings.
 * - `knowledge`, `table`, `file`, `logs`, `deployments`, `enrichment`: Chat's knowledge, table,
 *   file, log, deployment and enrichment tools.
 * - `search`, `translate`: Chat's own web search and model. These blocks spend Sim's money inside
 *   their handler, which nothing meters on a Chat call.
 * - `mcp`: MCP servers' own tools, which the permission group's MCP gate governs.
 */
const NON_INTEGRATION_BLOCK_TYPES: ReadonlySet<string> = new Set([
  OrganizationBlock.type,
  'function',
  'workflow',
  'workflow_input',
  'knowledge',
  'table',
  'file',
  'logs',
  'deployments',
  'enrichment',
  'search',
  'translate',
  'mcp',
])

function isNonIntegrationBlockType(blockType: string): boolean {
  return NON_INTEGRATION_BLOCK_TYPES.has(stripVersionSuffix(blockType))
}

/**
 * Whether only blocks that act on Sim itself expose `toolId`, so Chat must reach it through its
 * dedicated tool rather than as an integration tool. False for a tool no block exposes.
 */
export function isNonIntegrationTool(toolId: string): boolean {
  const owners = getBlockTypesByToolName(toolId)
  return owners.length > 0 && owners.every(isNonIntegrationBlockType)
}

/**
 * Returns the UNGATED universe of integration tools exposable to the copilot
 * agent: the latest version of each operation owned by a non-`hideFromToolbar`
 * integration block — INCLUDING unreleased `preview` blocks.
 *
 * Deliberately sourced from the raw `BLOCK_REGISTRY` (never the visibility-
 * projected `getAllBlocks`) so this process-global memo is deterministic and
 * can never be poisoned by whichever viewer's gated projection ran first.
 * Every per-viewer consumer MUST apply {@link filterExposedIntegrationTools}
 * before exposing the set.
 *
 * This is the single source of truth shared by VFS discovery
 * (components/integrations/**) and the deferred callable-tool payload, so the
 * agent can call exactly what it can discover — no orphan callable tools, and no
 * version drift between what the VFS shows and what is loadable.
 */
export function getExposedIntegrationTools(): ExposedIntegrationTool[] {
  if (cached) return cached

  // Map the tool ids each visible block exposes (both the raw id and its
  // version-stripped base name) to that block's service directory + type.
  const toolToBlocks = new Map<string, ExposedIntegrationToolOwner[]>()
  for (const block of Object.values(BLOCK_REGISTRY)) {
    if (block.hideFromToolbar || isNonIntegrationBlockType(block.type)) continue
    if (!block.tools?.access) continue
    const service = stripVersionSuffix(block.type)
    const owner = { service, blockType: block.type, preview: block.preview }
    for (const toolId of block.tools.access) {
      for (const key of [toolId, stripVersionSuffix(toolId)]) {
        const owners = toolToBlocks.get(key)
        if (owners) {
          if (!owners.some((existing) => existing.blockType === owner.blockType)) {
            owners.push(owner)
          }
        } else {
          toolToBlocks.set(key, [owner])
        }
      }
    }
  }

  const exposed: ExposedIntegrationTool[] = []
  const seen = new Set<string>()
  for (const [toolId, config] of Object.entries(getLatestVersionTools(toolRegistry))) {
    const baseName = stripVersionSuffix(toolId)
    const owners = toolToBlocks.get(toolId) ?? toolToBlocks.get(baseName)
    if (!owners || owners.length === 0) continue
    const owner = owners.find((candidate) => !candidate.preview) ?? owners[0]
    if (seen.has(baseName)) continue
    seen.add(baseName)
    const prefix = `${owner.service}_`
    const operation = baseName.startsWith(prefix) ? baseName.slice(prefix.length) : baseName
    exposed.push({
      toolId,
      config,
      service: owner.service,
      operation,
      blockType: owner.blockType,
      preview: owner.preview,
      owners,
    })
  }

  cached = exposed
  return exposed
}

/**
 * Per-viewer projection of the exposed set: drops tools whose owning block is
 * hidden under `vis` (unrevealed preview blocks — including with a null state —
 * and kill-switched types), and tools the viewer's permission group denies
 * outright. Both gates are required rather than defaulted: a surface that
 * applied only one of them would advertise tools its viewer cannot use, so the
 * omission is a compile error instead of a convention. Call
 * {@link projectIntegrationToolsForViewer}, which resolves both from a
 * permission config.
 */
export function filterExposedIntegrationTools(
  tools: ExposedIntegrationTool[],
  vis: BlockVisibilityState | null,
  isOwnerAllowed: (owner: ExposedIntegrationToolOwner) => boolean,
  isToolAllowed: IsToolAllowed
): ExposedIntegrationTool[] {
  return tools.flatMap((tool) => {
    if (!isToolAllowed(tool.toolId)) return []
    const owner = tool.owners.find(
      (candidate) =>
        !isHiddenUnder(vis, { type: candidate.blockType, preview: candidate.preview }) &&
        isOwnerAllowed(candidate)
    )
    return owner ? [{ ...tool, ...owner }] : []
  })
}

/** Test-only: clears the memoized set so registry changes are picked up. */
export function resetExposedIntegrationToolsCache(): void {
  cached = null
}
