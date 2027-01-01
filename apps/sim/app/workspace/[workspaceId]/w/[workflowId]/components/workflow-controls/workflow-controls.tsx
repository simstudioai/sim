'use client'

import { type ComponentType, memo, useState } from 'react'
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
import { Redo, SelectAll, Undo } from '@sim/emcn/icons'
import { useReactFlow } from '@xyflow/react'
import { useShallow } from 'zustand/react/shallow'
import { formatShortcut } from '@/lib/core/utils/platform'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { createCommand } from '@/app/workspace/[workspaceId]/utils/commands'
import { useCanvasViewport } from '@/hooks/use-canvas-viewport'
import { useCollaborativeWorkflow } from '@/hooks/use-collaborative-workflow'
import { useIsMobile } from '@/hooks/use-is-mobile'
import { useCanvasModeStore } from '@/stores/canvas-mode'

interface ToolbarButtonProps {
  label: string
  icon: ComponentType<{ className?: string }>
  onClick: () => void
  shortcut?: string
  /** Why the button is disabled, shown as its tooltip in place of the label; enabled when unset. */
  disabledReason?: string
}

function ToolbarButton({
  label,
  icon: Icon,
  shortcut,
  disabledReason,
  onClick,
}: ToolbarButtonProps) {
  // One element whether or not it is disabled, so focus stays on it when the last undo disables it.
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <Button
          aria-label={label}
          variant='quiet'
          size='icon'
          className='pointer-coarse:size-11'
          disabled={Boolean(disabledReason)}
          disabledReason={disabledReason}
          onClick={onClick}
        >
          <Icon className='size-3.5' />
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Content>
        {disabledReason ??
          (shortcut ? <Tooltip.Shortcut keys={shortcut}>{label}</Tooltip.Shortcut> : label)}
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

interface WorkflowControlsProps {
  /** Whether the viewer's role can change this workflow; without it Undo and Redo are left out. */
  canEdit: boolean
  /** Why Undo and Redo are paused while the connection is down. */
  pausedReason?: string
  canUndo: boolean
  canRedo: boolean
}

/**
 * Floating controls for canvas mode, undo/redo, and fit-to-view.
 */
export const WorkflowControls = memo(function WorkflowControls({
  canEdit,
  pausedReason,
  canUndo,
  canRedo,
}: WorkflowControlsProps) {
  const isMobile = useIsMobile()
  const reactFlowInstance = useReactFlow()
  const { fitViewToBounds } = useCanvasViewport(reactFlowInstance)
  const { mode, setMode } = useCanvasModeStore(
    useShallow((s) => ({ mode: s.mode, setMode: s.setMode }))
  )
  const { undo, redo } = useCollaborativeWorkflow()

  const handleFitToView = () => {
    fitViewToBounds({ padding: 0.1, duration: 300 })
  }

  useRegisterGlobalCommands([
    createCommand({
      id: 'fit-to-view',
      handler: handleFitToView,
    }),
    createCommand({
      id: 'add-agent',
      handler: () => {
        window.dispatchEvent(
          new CustomEvent('add-block-from-toolbar', {
            detail: { type: 'agent', enableTriggerMode: false },
          })
        )
      },
    }),
  ])

  const [isCanvasModeOpen, setIsCanvasModeOpen] = useState(false)
  const modeLabel = mode === 'hand' ? 'Mover' : 'Pointer'
  const ModeIcon = mode === 'hand' ? Hand : Cursor

  return (
    <div
      role='group'
      aria-label='Canvas controls'
      className='absolute bottom-3 left-3 z-10 flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-1'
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
            <Tooltip.Content>Canvas mode</Tooltip.Content>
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

          <ToolbarButton
            label='Undo'
            icon={Undo}
            shortcut={formatShortcut('Z')}
            onClick={undo}
            disabledReason={pausedReason ?? (canUndo ? undefined : 'Nothing to undo')}
          />
          <ToolbarButton
            label='Redo'
            icon={Redo}
            shortcut={formatShortcut('Z', { shift: true })}
            onClick={redo}
            disabledReason={pausedReason ?? (canRedo ? undefined : 'Nothing to redo')}
          />
        </>
      )}

      {(!isMobile || canEdit) && <div aria-hidden className='mx-1 h-5 w-px bg-[var(--border)]' />}
      <ToolbarButton
        label='Fit to view'
        icon={SelectAll}
        shortcut={formatShortcut('F', { shift: true })}
        onClick={handleFitToView}
      />
    </div>
  )
})
