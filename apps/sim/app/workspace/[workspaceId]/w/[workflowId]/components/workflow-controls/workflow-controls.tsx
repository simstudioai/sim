'use client'

import { memo, useState } from 'react'
import {
  Button,
  ChevronDown,
  cn,
  Cursor,
  disclosureChevronClass,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Hand,
  MenuActionItems,
  Tooltip,
} from '@sim/emcn'
import { Redo, Undo } from '@sim/emcn/icons'
import { useReactFlow } from '@xyflow/react'
import { useShallow } from 'zustand/react/shallow'
import { CanvasToolbar, CanvasToolbarButton } from '@/components/canvas-toolbar'
import { useSession } from '@/lib/auth/client'
import { formatShortcut } from '@/lib/core/utils/platform'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { createCommand } from '@/app/workspace/[workspaceId]/utils/commands'
import { useCanvasViewport } from '@/hooks/use-canvas-viewport'
import { useCollaborativeWorkflow } from '@/hooks/use-collaborative-workflow'
import { useIsMobile } from '@/hooks/use-is-mobile'
import { useCanvasModeStore } from '@/stores/canvas-mode'
import { useUndoRedoStore } from '@/stores/undo-redo'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'

interface WorkflowControlsProps {
  /** Whether the viewer's role can change this workflow; without it Undo and Redo are left out. */
  canEdit: boolean
  /** Why Undo and Redo are paused while the connection is down. */
  pausedReason?: string
}

/**
 * Floating controls for canvas mode, undo/redo, and fit-to-view.
 */
export const WorkflowControls = memo(function WorkflowControls({
  canEdit,
  pausedReason,
}: WorkflowControlsProps) {
  const isMobile = useIsMobile()
  const reactFlowInstance = useReactFlow()
  const { fitViewToBounds } = useCanvasViewport(reactFlowInstance)
  const { mode, setMode } = useCanvasModeStore(
    useShallow((s) => ({ mode: s.mode, setMode: s.setMode }))
  )
  const { undo, redo } = useCollaborativeWorkflow()
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)
  const { data: session } = useSession()
  const userId = session?.user?.id || 'unknown'
  const stacks = useUndoRedoStore((s) => s.stacks)
  const key = activeWorkflowId && userId ? `${activeWorkflowId}:${userId}` : ''
  const stack = (key && stacks[key]) || { undo: [], redo: [] }
  const canUndo = stack.undo.length > 0
  const canRedo = stack.redo.length > 0

  const handleFitToView = () => {
    fitViewToBounds({ padding: 0.1, duration: 300 })
  }

  useRegisterGlobalCommands([
    createCommand({
      id: 'fit-to-view',
      handler: handleFitToView,
    }),
  ])

  const [isCanvasModeOpen, setIsCanvasModeOpen] = useState(false)
  const modeLabel = mode === 'hand' ? 'Mover' : 'Pointer'
  const ModeIcon = mode === 'hand' ? Hand : Cursor

  return (
    <CanvasToolbar
      fitLabel='Fit to view'
      fitShortcut={formatShortcut('F', { shift: true })}
      onFit={handleFitToView}
    >
      {!isMobile && (
        <DropdownMenu open={isCanvasModeOpen} onOpenChange={setIsCanvasModeOpen}>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label={`Canvas mode: ${modeLabel}`}
                  variant='quiet'
                  className='h-7 gap-0.5 px-1.5 pointer-coarse:h-11'
                >
                  <ModeIcon className='size-3.5' />
                  <ChevronDown
                    className={cn(disclosureChevronClass, isCanvasModeOpen && 'rotate-180')}
                  />
                </Button>
              </DropdownMenuTrigger>
            </Tooltip.Trigger>
            <Tooltip.Content side='top'>Canvas mode</Tooltip.Content>
          </Tooltip.Root>
          <DropdownMenuContent side='top' align='start' sideOffset={8}>
            <MenuActionItems
              actions={[
                { label: 'Mover', checked: mode === 'hand', onSelect: () => setMode('hand') },
                { label: 'Pointer', checked: mode === 'cursor', onSelect: () => setMode('cursor') },
              ]}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {canEdit && (
        <>
          <div aria-hidden className='mx-1 hidden h-5 w-px bg-[var(--border)] md:block' />

          <CanvasToolbarButton
            label='Undo'
            icon={Undo}
            shortcut={formatShortcut('Z')}
            onClick={undo}
            disabled={!canUndo || Boolean(pausedReason)}
            disabledReason={pausedReason}
          />
          <CanvasToolbarButton
            label='Redo'
            icon={Redo}
            shortcut={formatShortcut('Z', { shift: true })}
            onClick={redo}
            disabled={!canRedo || Boolean(pausedReason)}
            disabledReason={pausedReason}
          />
        </>
      )}
    </CanvasToolbar>
  )
})
