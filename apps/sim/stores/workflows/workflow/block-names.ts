/**
 * Block names on the open canvas, readable without importing the canvas store. The store
 * reaches the whole block registry, so surfaces that only label things by block name —
 * like chat tool-call titles on the home page — read through this instead. The canvas
 * store provides the lookup when it loads; until then there is no canvas to name from.
 */

let lookupBlockName: ((blockId: string) => string | undefined) | null = null

/** Called by the canvas store when it loads. */
export function provideCanvasBlockNames(lookup: (blockId: string) => string | undefined): void {
  lookupBlockName = lookup
}

/** The name of a block on the open canvas, or `undefined` when there is none. */
export function getCanvasBlockName(blockId: string): string | undefined {
  return lookupBlockName?.(blockId)
}
