import { createLogger } from '@sim/logger'
import type { Edge } from '@xyflow/react'
import { DEFAULT_DUPLICATE_OFFSET } from '@/lib/workflows/autolayout/constants'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { getUniqueBlockName, regenerateBlockIds } from '@/stores/workflows/utils'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'
import type { BlockState, Loop, Parallel } from '@/stores/workflows/workflow/types'

/**
 * Canvas copy and paste. The clipboard itself lives on the workflow registry store,
 * but reading and pasting it needs the canvas stores, so these live with the canvas
 * rather than on the registry store the workspace shell loads on every route.
 */

const logger = createLogger('WorkflowClipboard')

/** Copies blocks, with their subflow children, edges and sub-block values, to the clipboard. */
export function copyBlocks(blockIds: string[]): void {
  if (blockIds.length === 0) return

  const workflowStore = useWorkflowStore.getState()
  const activeWorkflowId = useWorkflowRegistry.getState().activeWorkflowId
  const subBlockStore = useSubBlockStore.getState()

  const copiedBlocks: Record<string, BlockState> = {}
  const copiedSubBlockValues: Record<string, Record<string, unknown>> = {}
  const blockIdSet = new Set(blockIds)

  blockIds.forEach((blockId) => {
    const loop = workflowStore.loops[blockId]
    if (loop?.nodes) loop.nodes.forEach((n) => blockIdSet.add(n))
    const parallel = workflowStore.parallels[blockId]
    if (parallel?.nodes) parallel.nodes.forEach((n) => blockIdSet.add(n))
  })

  blockIdSet.forEach((blockId) => {
    const block = workflowStore.blocks[blockId]
    if (block) {
      copiedBlocks[blockId] = structuredClone(block)
      if (activeWorkflowId) {
        const blockValues = subBlockStore.workflowValues[activeWorkflowId]?.[blockId]
        if (blockValues) {
          copiedSubBlockValues[blockId] = structuredClone(blockValues)
        }
      }
    }
  })

  const copiedEdges = workflowStore.edges.filter(
    (edge) => blockIdSet.has(edge.source) && blockIdSet.has(edge.target)
  )

  const copiedLoops: Record<string, Loop> = {}
  Object.entries(workflowStore.loops).forEach(([loopId, loop]) => {
    if (blockIdSet.has(loopId)) {
      copiedLoops[loopId] = structuredClone(loop)
    }
  })

  const copiedParallels: Record<string, Parallel> = {}
  Object.entries(workflowStore.parallels).forEach(([parallelId, parallel]) => {
    if (blockIdSet.has(parallelId)) {
      copiedParallels[parallelId] = structuredClone(parallel)
    }
  })

  useWorkflowRegistry.setState({
    clipboard: {
      blocks: copiedBlocks,
      edges: copiedEdges,
      subBlockValues: copiedSubBlockValues,
      loops: copiedLoops,
      parallels: copiedParallels,
      timestamp: Date.now(),
    },
  })

  logger.info('Copied blocks to clipboard', { count: Object.keys(copiedBlocks).length })
}

/**
 * The clipboard's blocks with fresh ids and unique names, offset for pasting into the
 * active workflow, or `null` when there is nothing to paste.
 */
export function preparePasteData(
  positionOffset: { x: number; y: number } = DEFAULT_DUPLICATE_OFFSET
): {
  blocks: Record<string, BlockState>
  edges: Edge[]
  loops: Record<string, Loop>
  parallels: Record<string, Parallel>
  subBlockValues: Record<string, Record<string, unknown>>
} | null {
  const { clipboard, activeWorkflowId } = useWorkflowRegistry.getState()
  if (!clipboard || Object.keys(clipboard.blocks).length === 0) return null
  if (!activeWorkflowId) return null

  const { blocks, edges, loops, parallels, subBlockValues } = regenerateBlockIds(
    clipboard.blocks,
    clipboard.edges,
    clipboard.loops,
    clipboard.parallels,
    clipboard.subBlockValues,
    positionOffset,
    useWorkflowStore.getState().blocks,
    getUniqueBlockName
  )
  return { blocks, edges, loops, parallels, subBlockValues }
}
