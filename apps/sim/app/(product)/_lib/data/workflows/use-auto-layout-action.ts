import { useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAutoLayout } from '@/components/workflow-editor/hooks/use-auto-layout'
import { toast } from '@/lib/toast/sink'
import type { CanvasViewportOptions } from '@/hooks/use-canvas-viewport'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

interface AutoLayoutActionInput {
  workflowId: string | null
  /** Whether the viewer may change this workflow: edit access and no workflow or folder lock. */
  canMutate: boolean
  isExecuting: boolean
  viewport: CanvasViewportOptions
}

/**
 * The one Auto layout action the canvas menu, the header menu and Shift+L share: the same guards,
 * one run at a time, and a toast when the layout fails.
 */
export function useAutoLayoutAction({
  workflowId,
  canMutate,
  isExecuting,
  viewport,
}: AutoLayoutActionInput) {
  const { handleAutoLayout } = useAutoLayout(workflowId, viewport)
  const running = useRef(false)
  const [isRunning, setIsRunning] = useState(false)
  const { hasBlocks, hasLockedBlocks } = useWorkflowStore(
    useShallow((state) => {
      const blocks = Object.values(state.blocks)
      return {
        hasBlocks: blocks.length > 0,
        hasLockedBlocks: blocks.some((block) => block.locked),
      }
    })
  )
  const disabled = !canMutate || isExecuting || isRunning || !hasBlocks || hasLockedBlocks

  const run = async () => {
    if (disabled || running.current) return
    running.current = true
    setIsRunning(true)
    try {
      const result = await handleAutoLayout()
      if (!result.success && result.error) toast.error(result.error)
    } finally {
      running.current = false
      setIsRunning(false)
    }
  }

  return {
    run,
    disabled,
    disabledReason: hasLockedBlocks ? 'Unlock blocks to use auto layout' : undefined,
  }
}
