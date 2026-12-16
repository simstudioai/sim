import { useShallow } from 'zustand/react/shallow'
import { useSession } from '@/lib/auth/client'
import { useUndoRedoStore } from '@/stores/undo-redo'

/**
 * Whether the viewer has anything to undo or redo on a workflow. Subscribes to the two answers
 * only, so another workflow's or collaborator's stack never re-renders the caller. The stack key's
 * user falls back to `unknown` exactly as the undo recorder's does.
 */
export function useCanUndoRedo(workflowId: string | null): { canUndo: boolean; canRedo: boolean } {
  const { data: session } = useSession()
  const userId = session?.user?.id || 'unknown'
  return useUndoRedoStore(
    useShallow((state) => {
      const stack = workflowId ? state.stacks[`${workflowId}:${userId}`] : undefined
      return {
        canUndo: (stack?.undo.length ?? 0) > 0,
        canRedo: (stack?.redo.length ?? 0) > 0,
      }
    })
  )
}
