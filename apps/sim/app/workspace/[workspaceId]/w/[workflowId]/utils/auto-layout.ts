import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { Edge } from '@xyflow/react'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  putWorkflowNormalizedStateContract,
  workflowAutoLayoutContract,
  type WorkflowStateContractInput,
} from '@/lib/api/contracts/workflows'
import {
  DEFAULT_HORIZONTAL_SPACING,
  DEFAULT_LAYOUT_PADDING,
  DEFAULT_VERTICAL_SPACING,
} from '@/lib/workflows/autolayout/constants'
import { mergeSubblockState } from '@/stores/workflows/utils'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'
import type { BlockState } from '@/stores/workflows/workflow/types'

const logger = createLogger('AutoLayoutUtils')

/** Why auto layout cannot run, shared by the disabled control and a run that is refused. */
export const AUTO_LAYOUT_NEEDS_BLOCKS = 'Add blocks to use auto layout'
export const AUTO_LAYOUT_LOCKED = 'Unlock blocks to use auto layout'

/**
 * Auto layout options interface
 */
export interface AutoLayoutOptions {
  spacing?: {
    horizontal?: number
    vertical?: number
  }
  alignment?: 'start' | 'center' | 'end'
  padding?: {
    x?: number
    y?: number
  }
  gridSize?: number
}

/**
 * Apply auto layout and update store
 * Standalone utility for use outside React context (event handlers, tools, etc.)
 */
export async function applyAutoLayoutAndUpdateStore(
  workflowId: string,
  options: AutoLayoutOptions = {}
): Promise<{
  success: boolean
  error?: string
}> {
  try {
    const workflowStore = useWorkflowStore.getState()
    const { blocks, edges, loops = {}, parallels = {} } = workflowStore

    logger.info('Auto layout store data:', {
      workflowId,
      blockCount: Object.keys(blocks).length,
      edgeCount: edges.length,
      loopCount: Object.keys(loops).length,
      parallelCount: Object.keys(parallels).length,
    })

    if (Object.keys(blocks).length === 0) {
      logger.warn('No blocks to layout', { workflowId })
      return { success: false, error: AUTO_LAYOUT_NEEDS_BLOCKS }
    }

    // Check for locked blocks - auto-layout is disabled when blocks are locked
    const hasLockedBlocks = Object.values(blocks).some((block) => block.locked)
    if (hasLockedBlocks) {
      logger.info('Auto layout skipped: workflow contains locked blocks', { workflowId })
      return { success: false, error: AUTO_LAYOUT_LOCKED }
    }

    // Merge with default options
    const layoutOptions = {
      spacing: {
        horizontal: options.spacing?.horizontal ?? DEFAULT_HORIZONTAL_SPACING,
        vertical: options.spacing?.vertical ?? DEFAULT_VERTICAL_SPACING,
      },
      alignment: options.alignment ?? 'center',
      padding: {
        x: options.padding?.x ?? DEFAULT_LAYOUT_PADDING.x,
        y: options.padding?.y ?? DEFAULT_LAYOUT_PADDING.y,
      },
      gridSize: options.gridSize,
    }

    let result: Awaited<ReturnType<typeof requestJson<typeof workflowAutoLayoutContract>>>
    try {
      result = await requestJson(workflowAutoLayoutContract, {
        params: { id: workflowId },
        body: {
          ...layoutOptions,
          blocks,
          edges,
          loops,
          parallels,
        },
      })
    } catch (error) {
      logger.error('Auto layout API call failed:', { error: getErrorMessage(error) })
      return { success: false, error: getUserFacingErrorMessage(error, '') }
    }

    // The contract's `workflowBlockStateSchema` and the store's `BlockState`
    // describe the same runtime shape but TS sees the contract's
    // `SubBlockState.value` as `unknown` (zod default) while the store
    // narrows it to the editor's per-input value union. The contract's
    // shape is structurally a supertype of the store's, so this is a
    // single safe widening cast (store -> wire) on the way back in.
    const layoutedBlocks: Record<string, BlockState> =
      (result.data.layoutedBlocks as Record<string, BlockState>) || blocks
    const mergedBlocks = mergeSubblockState(layoutedBlocks, workflowId)

    const newWorkflowState = {
      ...workflowStore.getWorkflowState(),
      blocks: mergedBlocks,
      lastSaved: Date.now(),
    }

    useWorkflowStore.getState().replaceWorkflowState(newWorkflowState)

    logger.info('Successfully updated workflow store with auto layout', { workflowId })

    // Persist the changes to the database optimistically
    try {
      useWorkflowStore.getState().updateLastSaved()

      const { dragStartPosition, ...stateToSave } = newWorkflowState

      type ContractEdgeInput = WorkflowStateContractInput['edges'][number]

      // Mirror the diff store's sanitization: schema rejects nullable
      // sourceHandle/targetHandle (input type is `string | undefined`),
      // but the store's reactflow `Edge` type carries `string | null |
      // undefined`. Drop nulls before sending so the contract input
      // parses cleanly.
      const sanitizedEdges: ContractEdgeInput[] = (stateToSave.edges || []).map((edge: Edge) => {
        const { sourceHandle, targetHandle, ...rest } = edge
        const sanitized: ContractEdgeInput = { ...rest } as ContractEdgeInput
        if (typeof sourceHandle === 'string' && sourceHandle.length > 0) {
          sanitized.sourceHandle = sourceHandle
        }
        if (typeof targetHandle === 'string' && targetHandle.length > 0) {
          sanitized.targetHandle = targetHandle
        }
        return sanitized
      })

      const cleanedWorkflowState: WorkflowStateContractInput = {
        ...stateToSave,
        loops: stateToSave.loops || {},
        parallels: stateToSave.parallels || {},
        edges: sanitizedEdges,
      }

      await requestJson(putWorkflowNormalizedStateContract, {
        params: { id: workflowId },
        body: cleanedWorkflowState,
      })

      logger.info('Auto layout successfully persisted to database', { workflowId })
      return { success: true }
    } catch (saveError) {
      logger.error('Failed to save auto layout to database, reverting store changes:', {
        workflowId,
        error: saveError,
      })

      // Revert the store changes since database save failed
      const revertBlocks = mergeSubblockState(blocks, workflowId)
      useWorkflowStore.getState().replaceWorkflowState({
        ...workflowStore.getWorkflowState(),
        blocks: revertBlocks,
        lastSaved: workflowStore.lastSaved,
      })

      return {
        success: false,
        error: getUserFacingErrorMessage(saveError, "Couldn't save the new positions"),
      }
    }
  } catch (error) {
    logger.error('Failed to update store with auto layout:', {
      workflowId,
      error: getErrorMessage(error),
    })

    return {
      success: false,
      error: getUserFacingErrorMessage(error, ''),
    }
  }
}
