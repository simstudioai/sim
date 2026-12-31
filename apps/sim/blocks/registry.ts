import { stripVersionSuffix } from '@sim/utils/string'
import { overlayBlocks, resolveOverlayBlock } from '@/blocks/custom/overlay'
import {
  normalizeBlockType,
  ownEntry,
  resolveLatestEntry,
  versionCandidates,
} from '@/blocks/lookup'
import { BLOCK_META_REGISTRY, BLOCK_REGISTRY } from '@/blocks/registry-maps'
import type { BlockCategory, BlockConfig, BlockMeta } from '@/blocks/types'
import { overlayVisibility } from '@/blocks/visibility/context'
import {
  canonicalForViewer,
  effectiveHidden,
  projectAllForViewer,
  projectBlock,
  visibilityInert,
} from '@/blocks/visibility/projection'

/** Get the block config for a single block type. Falls back to the custom-block overlay. */
export function getBlock(type: string): BlockConfig | undefined {
  return (
    ownEntry(BLOCK_REGISTRY, type) ??
    ownEntry(BLOCK_REGISTRY, normalizeBlockType(type)) ??
    resolveOverlayBlock(type)
  )
}

/**
 * Whether any registered block is an unreleased `preview` block. Computed once,
 * on first use rather than at module scope.
 *
 * `blocks/registry-maps` and this module sit in an import cycle (a block config
 * reaches back here through `providers/utils` → `tools/params` → `blocks/index`),
 * so whichever module the cycle is entered through evaluates first. Reading
 * `BLOCK_REGISTRY` at module scope therefore threw
 * `ReferenceError: Cannot access 'BLOCK_REGISTRY' before initialization` for
 * anything that imported `blocks/registry-maps` directly — scripts and tests
 * under Bun. It only worked under Turbopack because that bundler happened to
 * order the modules favourably, which is not a guarantee to build on.
 */
let hasPreviewBlocks: boolean | undefined
function anyPreviewBlocks(): boolean {
  hasPreviewBlocks ??= Object.values(BLOCK_REGISTRY).some((block) => block.preview)
  return hasPreviewBlocks
}

/**
 * All block configs, including any in-scope custom blocks from the overlay,
 * projected through the viewer's block visibility. Execution paths are
 * unaffected: they resolve via the pure {@link getBlock}.
 */
export function getAllBlocks(): BlockConfig[] {
  return projectAllForViewer(
    [...Object.values(BLOCK_REGISTRY), ...overlayBlocks()],
    anyPreviewBlocks()
  )
}

/**
 * The newest version of a block type, projected through the viewer's visibility.
 *
 * The detail-read counterpart of {@link getAllBlocks}, and the two must agree.
 * {@link getBlock} is a pure key lookup: it answers `confluence` with the
 * superseded v1 (which carries `hideFromToolbar`, so a catalog read of it 404s
 * while the list contains `confluence_v2`), and it never applies the
 * " (Preview)" display suffix a revealed preview block carries in the list. This
 * resolves the version the way {@link getLatestBlock} does and projects the
 * result the way {@link getAllBlocks} does, so a detail read can never
 * contradict the list it came from. Execution paths keep using the pure
 * {@link getBlock}.
 */
export function getLatestBlockForViewer(type: string): BlockConfig | undefined {
  const vis = overlayVisibility()
  const overlay = resolveOverlayBlock(type)
  const inert = visibilityInert(anyPreviewBlocks(), vis)

  for (const candidate of versionCandidates(BLOCK_REGISTRY, type)) {
    if (!effectiveHidden(candidate, vis)) {
      return inert ? candidate : projectBlock(candidate, vis)
    }
  }

  if (overlay && !effectiveHidden(overlay, vis)) {
    return inert ? overlay : projectBlock(overlay, vis)
  }
  return undefined
}

let blockByTool: Map<string, BlockConfig> | undefined

/** Find the first block, in registry order, whose `tools.access` contains the given tool id. */
export function getBlockByToolName(toolName: string): BlockConfig | undefined {
  if (!blockByTool) {
    blockByTool = new Map()
    for (const block of Object.values(BLOCK_REGISTRY)) {
      for (const toolId of block.tools?.access ?? []) {
        if (!blockByTool.has(toolId)) blockByTool.set(toolId, block)
      }
    }
  }
  return blockByTool.get(toolName)
}

let blockTypesByTool: Map<string, string[]> | undefined

/**
 * Every registered block type whose `tools.access` declares any version of the tool, hidden and
 * superseded blocks included, in registry order. Versions are folded together, as the integration
 * catalog folds them, so a tool version no block lists still has the owners of the versions that
 * are listed. Empty for a tool no block exposes.
 */
export function getBlockTypesByToolName(toolName: string): readonly string[] {
  if (!blockTypesByTool) {
    const index = new Map<string, string[]>()
    for (const block of Object.values(BLOCK_REGISTRY)) {
      for (const accessId of block.tools?.access ?? []) {
        const key = stripVersionSuffix(accessId)
        const owners = index.get(key)
        if (!owners) index.set(key, [block.type])
        else if (!owners.includes(block.type)) owners.push(block.type)
      }
    }
    blockTypesByTool = index
  }
  return blockTypesByTool.get(stripVersionSuffix(toolName)) ?? []
}

/**
 * Resolve the canonical (highest-version) block for a base type. Handles
 * versioned variants like `confluence_v2`: callers pass `confluence` and
 * receive the latest implementation.
 */
export function getLatestBlock(baseType: string): BlockConfig | undefined {
  return resolveLatestEntry(BLOCK_REGISTRY, baseType)?.entry
}

/**
 * The canonical "latest-version, toolbar-visible" set of blocks for a
 * category. This is the single source of truth shared by every surface that
 * extracts blocks for presentation — the toolbar, the search/mention engine,
 * and the integrations catalog. A block is included when its `category`
 * matches and it is not effectively hidden: not `hideFromToolbar` (superseded
 * versions), not an unrevealed `preview` block, and not kill-switched for the
 * viewer. Visible blocks are projected so revealed preview blocks carry their
 * " (Preview)" display suffix.
 */
export function getCanonicalBlocksByCategory(category: BlockCategory): BlockConfig[] {
  return canonicalForViewer(
    [...Object.values(BLOCK_REGISTRY), ...overlayBlocks()],
    category,
    anyPreviewBlocks()
  )
}

/**
 * Get the presentation/catalog meta for a block type, resolving through the
 * version suffix. Metas are keyed under the base type (e.g. `confluence`, not
 * `confluence_v2`), so a versioned lookup falls back to the stripped base.
 */
export function getBlockMeta(type: string): BlockMeta | undefined {
  const normalized = normalizeBlockType(type)
  return (
    BLOCK_META_REGISTRY[type] ??
    BLOCK_META_REGISTRY[normalized] ??
    BLOCK_META_REGISTRY[stripVersionSuffix(normalized)]
  )
}

/**
 * Raw block registry map keyed by block type. Prefer the typed accessors
 * (`getBlock`, `getAllBlocks`, `getCanonicalBlocksByCategory`); this is retained
 * for callers that need the underlying record directly.
 *
 * A function rather than an eager `const` alias: binding `BLOCK_REGISTRY` at
 * module scope re-introduces the initialization-order failure that
 * {@link anyPreviewBlocks} documents, since this module can evaluate before
 * `blocks/registry-maps` has finished.
 */
export function getBlockRegistry(): Record<string, BlockConfig> {
  return BLOCK_REGISTRY
}

export type { BlockCategory }
