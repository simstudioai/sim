import { getErrorMessage } from '@sim/utils/errors'
import { type BlockState, isSubflowType, type WorkflowState } from '@sim/workflow-types/workflow'
import { getWorkflowInvocationTarget } from '@/lib/workflows/streaming/nested-output-options'
import {
  formatInternalOutputSelector,
  parseStoredOutputSelector,
  resolveOutputBlockRef,
} from '@/lib/workflows/streaming/output-selector'
import { BlockType, normalizeName } from '@/executor/constants'

interface ResolveOutputSelectorsOptions {
  selectedOutputs: readonly string[] | undefined
  currentBlocks: Record<string, BlockState>
  /**
   * Set when the caller is anonymous (a public API run). Selection is then limited to
   * {@link getReturnedBlockIds}, so it can never reveal a block the run would not return.
   */
  publicAccess?: { edges: WorkflowState['edges'] }
}

/**
 * The blocks whose output a run can return when nothing is selected: the Response blocks, or
 * without one the blocks that end the workflow. A block inside a loop or parallel is never one,
 * because the container's aggregate is returned instead.
 */
export function getReturnedBlockIds(
  blocks: Record<string, BlockState>,
  edges: WorkflowState['edges']
): ReadonlySet<string> {
  const enabled = Object.values(blocks).filter((block) => block.enabled)
  const responses = enabled.filter((block) => block.type === BlockType.RESPONSE)
  if (responses.length > 0) return new Set(responses.map((block) => block.id))

  const enabledById = new Map(enabled.map((block) => [block.id, block]))
  const continued = new Set<string>()
  for (const { source, target } of edges) {
    const targetBlock = enabledById.get(target)
    if (!targetBlock) continue
    /** A container's edge to its own first block does not lead past the container. */
    const entersContainer =
      targetBlock.data?.parentId === source && isSubflowType(blocks[source]?.type)
    if (!entersContainer) continued.add(source)
  }
  return new Set(
    enabled
      .filter((block) => !block.data?.parentId && !continued.has(block.id))
      .map((block) => block.id)
  )
}

/**
 * Resolves a current-workflow block reference, naming the blocks the caller could
 * have meant when it matches none. A silently empty `blockOutputs` made a typo in
 * `--select-output` indistinguishable from a block that produced nothing; the
 * available names are the fix, so they travel with the refusal. An ambiguous
 * reference (two blocks normalizing to one name) keeps the resolver's own error.
 */
function resolveCurrentBlockId(
  blockRef: string,
  selector: string,
  currentBlocks: Record<string, BlockState>
): string {
  try {
    return resolveOutputBlockRef(blockRef, currentBlocks)
  } catch (error) {
    const blocks = Object.values(currentBlocks)
    const normalizedRef = normalizeName(blockRef)
    const known = blocks.some(
      (block) => block.id === blockRef || normalizeName(block.name || '') === normalizedRef
    )
    if (known) throw error
    const available = blocks
      .map((block) => block.name?.trim() || block.id)
      .sort((a, b) => a.localeCompare(b))
    throw new Error(
      `Unknown block "${blockRef}" in selector "${selector}". Available blocks: ${available.join(', ')}`
    )
  }
}

function createSelectorResolver({
  currentBlocks,
  publicAccess,
}: Omit<ResolveOutputSelectorsOptions, 'selectedOutputs'>): (selector: string) => string {
  const currentBlockRefs = new Set<string>()
  const childWorkflowIds = new Set<string>()
  for (const block of Object.values(currentBlocks)) {
    currentBlockRefs.add(block.id)
    currentBlockRefs.add(normalizeName(block.name || ''))
    const childWorkflowId = getWorkflowInvocationTarget(block)
    if (childWorkflowId) childWorkflowIds.add(childWorkflowId)
  }

  const resolve = (selector: string) => {
    const parsed = parseStoredOutputSelector(selector, { currentBlockRefs, childWorkflowIds })
    const blockId = parsed.workflowId
      ? parsed.blockId
      : resolveCurrentBlockId(parsed.blockId, selector, currentBlocks)
    return {
      blockId: parsed.workflowId ? undefined : blockId,
      resolved: formatInternalOutputSelector(blockId, parsed.path, parsed.workflowId),
    }
  }
  if (!publicAccess) return (selector) => resolve(selector).resolved

  const returnedBlockIds = getReturnedBlockIds(currentBlocks, publicAccess.edges)
  return (selector) => {
    try {
      const { blockId, resolved } = resolve(selector)
      if (blockId && returnedBlockIds.has(blockId)) return resolved
    } catch {}
    /** One message for every refusal, so it never tells an anonymous caller which blocks exist. */
    throw new Error(
      `"${selector}" is not an output this public workflow returns. Select an output of its Response block, or of its last block when it has none, or use an API key.`
    )
  }
}

/**
 * Resolves current-workflow names and leaves child names for its authorized loader. Throws on
 * the first selector that names no block, so a caller can refuse the request before running.
 */
export function resolveOutputSelectors({
  selectedOutputs,
  ...resolverOptions
}: ResolveOutputSelectorsOptions): string[] | undefined {
  if (!selectedOutputs || selectedOutputs.length === 0) return selectedOutputs?.slice()
  return selectedOutputs.map(createSelectorResolver(resolverOptions))
}

export interface LenientOutputSelectorResolution {
  /** Resolved internal selectors, in caller order, without the rejected ones. */
  selectedOutputs: string[]
  rejected: Array<{ selector: string; reason: string }>
}

/**
 * Resolves like {@link resolveOutputSelectors} but drops a selector that names no block
 * instead of throwing. For surfaces whose contract has always tolerated a stale selector,
 * where refusing it now would break callers that worked before.
 */
export function resolveOutputSelectorsLeniently({
  selectedOutputs,
  ...resolverOptions
}: ResolveOutputSelectorsOptions): LenientOutputSelectorResolution {
  const resolution: LenientOutputSelectorResolution = { selectedOutputs: [], rejected: [] }
  if (!selectedOutputs || selectedOutputs.length === 0) return resolution
  const resolve = createSelectorResolver(resolverOptions)
  for (const selector of selectedOutputs) {
    try {
      resolution.selectedOutputs.push(resolve(selector))
    } catch (error) {
      resolution.rejected.push({ selector, reason: getErrorMessage(error) })
    }
  }
  return resolution
}
