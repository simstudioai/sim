import { useCallback } from 'react'
import { toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useReactFlow } from '@xyflow/react'
import { toastError } from '@/lib/api/client/error-toast'
import type { AutoLayoutOptions } from '@/app/workspace/[workspaceId]/w/[workflowId]/utils/auto-layout'
import { applyAutoLayoutAndUpdateStore as applyAutoLayoutStandalone } from '@/app/workspace/[workspaceId]/w/[workflowId]/utils/auto-layout'
import { useSnapToGridSize } from '@/hooks/queries/general-settings'
import type { CanvasViewportOptions } from '@/hooks/use-canvas-viewport'
import { useCanvasViewport } from '@/hooks/use-canvas-viewport'

export type { AutoLayoutOptions }

const logger = createLogger('useAutoLayout')

interface AutoLayoutAvailability {
  hasBlocks: boolean
  hasLockedBlocks: boolean
  isExecuting: boolean
  /** Why edits are paused while the connection is down. */
  editPausedReason?: string
}

/**
 * Why auto layout is unavailable, or `undefined` when it can run. One rule for the canvas menu,
 * the Shift+L shortcut and the panel ⋯.
 */
export function getAutoLayoutBlockedReason({
  hasBlocks,
  hasLockedBlocks,
  isExecuting,
  editPausedReason,
}: AutoLayoutAvailability): string | undefined {
  if (editPausedReason) return editPausedReason
  if (!hasBlocks) return 'Add blocks to use auto layout'
  if (hasLockedBlocks) return 'Unlock blocks to use auto layout'
  if (isExecuting) return 'Workflow is running'
  return undefined
}

/**
 * Hook providing auto-layout functionality for workflows.
 * Binds workflowId context and provides memoized callback for React components.
 * Includes automatic fitView animation after successful layout.
 * Automatically uses the user's snap-to-grid setting for grid-aligned layout.
 *
 * Note: This hook requires a ReactFlowProvider ancestor.
 */
export function useAutoLayout(workflowId: string | null, options?: CanvasViewportOptions) {
  const reactFlowInstance = useReactFlow()
  const { fitViewToBounds } = useCanvasViewport(reactFlowInstance, options)
  const snapToGridSize = useSnapToGridSize()

  const applyAutoLayoutAndUpdateStore = useCallback(
    async (options: AutoLayoutOptions = {}) => {
      if (!workflowId) {
        return { success: false, error: 'No workflow ID provided' }
      }
      // Include gridSize from user's snap-to-grid setting
      const optionsWithGrid: AutoLayoutOptions = {
        ...options,
        gridSize: options.gridSize ?? (snapToGridSize > 0 ? snapToGridSize : undefined),
      }
      return applyAutoLayoutStandalone(workflowId, optionsWithGrid)
    },
    [workflowId, snapToGridSize]
  )

  /**
   * Applies auto-layout and animates to fit all blocks in view. A failure raises a notification,
   * and so does a `blockedReason` (from {@link getAutoLayoutBlockedReason}), without running.
   */
  const handleAutoLayout = useCallback(
    async (blockedReason?: string) => {
      const title = "Couldn't auto layout workflow"
      const notifyFailure = (description?: string) =>
        toast.error(title, { description: description || undefined })

      if (blockedReason) {
        notifyFailure(blockedReason)
        return
      }
      try {
        const result = await applyAutoLayoutAndUpdateStore()
        if (result.success) {
          logger.info('Auto layout completed successfully')
          requestAnimationFrame(() => {
            fitViewToBounds({ padding: 0.15, duration: 600 })
          })
        } else {
          logger.error('Auto layout failed:', result.error)
          notifyFailure(result.error)
        }
      } catch (error) {
        logger.error('Auto layout error:', error)
        toastError(title, error)
      }
    },
    [applyAutoLayoutAndUpdateStore, fitViewToBounds]
  )

  return { handleAutoLayout }
}
