import type { BlockVisibilityState } from '@/lib/core/config/block-visibility'
import type { BlockConfig } from '@/blocks/types'
import { isHiddenUnder, overlayVisibility } from '@/blocks/visibility/context'

/**
 * The fields the viewer projection reads and writes. Both the executable registry's
 * `BlockConfig`s and the display catalog's entries satisfy it, so the two apply one rule.
 */
export type ProjectableBlock = Pick<BlockConfig, 'type' | 'name' | 'preview' | 'hideFromToolbar'>

/**
 * True when the visibility projection cannot change any block, so accessors can
 * return raw arrays untouched: no `preview` blocks exist (they must be hidden
 * even with a null state) and no kill-switch entries apply.
 */
export function visibilityInert(
  hasPreviewBlocks: boolean,
  vis: BlockVisibilityState | null
): boolean {
  if (hasPreviewBlocks) return false
  return vis === null || vis.disabled.size === 0
}

/**
 * Effective hidden state for discovery surfaces: static `hideFromToolbar`
 * (superseded versions, disabled custom blocks) plus the per-viewer visibility
 * predicate ({@link isHiddenUnder}: unrevealed `preview` blocks — fail-closed
 * even without a context — and kill-switched types).
 */
export function effectiveHidden(
  block: ProjectableBlock,
  vis: BlockVisibilityState | null
): boolean {
  if (block.hideFromToolbar) return true
  return isHiddenUnder(vis, block)
}

/**
 * Project a block through the viewer's visibility: gated blocks become shallow
 * clones with `hideFromToolbar: true` (CLONE-NOT-REMOVE — gated blocks must stay
 * in full-list output because `.find`-by-type consumers rely on it), and
 * revealed-but-not-GA preview blocks get a display " (Preview)" name suffix.
 * The `!block.hideFromToolbar` guard keeps already-hidden blocks (including
 * disabled custom blocks) un-cloned and never suffixed.
 */
export function projectBlock<T extends ProjectableBlock>(
  block: T,
  vis: BlockVisibilityState | null
): T {
  if (effectiveHidden(block, vis) && !block.hideFromToolbar) {
    return { ...block, hideFromToolbar: true }
  }
  if (block.preview && vis?.previewTagged.has(block.type)) {
    return { ...block, name: `${block.name} (Preview)` }
  }
  return block
}

/**
 * Every block, projected through the viewer's visibility: what `getAllBlocks` and
 * `getAllBlockDisplays` return for their own records (custom blocks included).
 */
export function projectAllForViewer<T extends ProjectableBlock>(
  blocks: T[],
  hasPreviewBlocks: boolean
): T[] {
  const vis = overlayVisibility()
  if (visibilityInert(hasPreviewBlocks, vis)) return blocks
  return blocks.map((block) => projectBlock(block, vis))
}

/**
 * The visible blocks of a category, projected through the viewer's visibility: the
 * set every presentation surface lists, for `getCanonicalBlocksByCategory` and
 * `getCanonicalBlockDisplaysByCategory`.
 */
export function canonicalForViewer<T extends ProjectableBlock & Pick<BlockConfig, 'category'>>(
  blocks: T[],
  category: BlockConfig['category'],
  hasPreviewBlocks: boolean
): T[] {
  const vis = overlayVisibility()
  const visible = blocks.filter(
    (block) => block.category === category && !effectiveHidden(block, vis)
  )
  return visibilityInert(hasPreviewBlocks, vis)
    ? visible
    : visible.map((block) => projectBlock(block, vis))
}
