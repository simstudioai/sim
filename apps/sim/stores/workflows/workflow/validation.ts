import {
  generateLoopBlocks,
  generateParallelBlocks,
} from '@sim/workflow-persistence/subflow-helpers'
import { detachParentCycles } from '@sim/workflow-types/workflow'
import { validateEdges } from '@/stores/workflows/workflow/edge-validation'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

export interface NormalizationResult {
  state: WorkflowState
  warnings: string[]
}

function isContainerType(type: string | undefined): boolean {
  return type === 'loop' || type === 'parallel'
}

export function normalizeWorkflowState(workflowState: WorkflowState): NormalizationResult {
  const warnings: string[] = []
  const namedBlocks = structuredClone(workflowState.blocks || {})

  for (const [blockId, block] of Object.entries(namedBlocks)) {
    if (!block?.type || !block?.name) {
      warnings.push(`Dropped invalid block "${blockId}" because it is missing type or name`)
      delete namedBlocks[blockId]
    }
  }

  const { blocks, detachedIds } = detachParentCycles(namedBlocks)
  warnings.push(...detachedIds.map((id) => `Cleared invalid parentId for block "${id}"`))

  for (const [blockId, block] of Object.entries(blocks)) {
    const parentId = block.data?.parentId
    if (!parentId) {
      continue
    }

    const parentBlock = blocks[parentId]
    const parentIsValidContainer = Boolean(parentBlock && isContainerType(parentBlock.type))

    if (!parentIsValidContainer) {
      warnings.push(`Cleared invalid parentId for block "${blockId}"`)
      block.data = {
        ...(block.data || {}),
        parentId: undefined,
        extent: undefined,
      }
      continue
    }

    if (block.data?.extent !== 'parent') {
      block.data = {
        ...(block.data || {}),
        extent: 'parent',
      }
    }
  }

  const edgeValidation = validateEdges(workflowState.edges || [], blocks)
  warnings.push(
    ...edgeValidation.dropped.map(({ edge, reason }) => `Dropped edge "${edge.id}": ${reason}`)
  )

  return {
    state: {
      ...workflowState,
      blocks,
      edges: edgeValidation.valid,
      loops: generateLoopBlocks(blocks),
      parallels: generateParallelBlocks(blocks),
    },
    warnings,
  }
}
