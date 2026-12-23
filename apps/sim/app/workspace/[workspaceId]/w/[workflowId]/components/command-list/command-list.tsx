'use client'

import { useCallback } from 'react'
import { Button, cn, focusRingClass, handleKeyboardActivation, Library } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import Image from 'next/image'
import { AgentIcon } from '@/components/icons'
import { isMacPlatform } from '@/lib/core/utils/platform'
import { useResourceRouter } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { usePreventZoom } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks'
import { useSearchModalStore } from '@/stores/modals/search/store'

const logger = createLogger('WorkflowCommandList')

/**
 * Command item data structure
 */
interface CommandItem {
  /** Display label for the command */
  label: string
  /** Icon component rendered beside the label */
  icon: React.ComponentType<{ className?: string }>
  /** Keyboard shortcut keys (can be single or array for multiple keys) */
  shortcut: string | string[]
}

/**
 * Available commands list
 */
const commands: CommandItem[] = [
  {
    label: 'New agent',
    icon: AgentIcon,
    shortcut: ['⇧', 'A'],
  },
  {
    label: 'Logs',
    icon: Library,
    shortcut: 'L',
  },
  {
    label: 'Search blocks',
    icon: Search,
    shortcut: 'K',
  },
]

/**
 * CommandList component that displays available commands with keyboard shortcuts
 * Centered on the screen for empty workflows
 */
export function CommandList() {
  const { workspaceId } = useWorkflowScope()
  const router = useResourceRouter()
  const openSearchModal = useSearchModalStore((s) => s.open)
  const preventZoomRef = usePreventZoom()
  const primaryModifier = isMacPlatform() ? '⌘' : 'Ctrl'

  /**
   * Handle click on a command row.
   *
   * Mirrors the behavior of the corresponding global keyboard shortcuts:
   * - New agent: add an agent block to the canvas
   * - Logs: navigate to workspace logs
   * - Search blocks: open the universal search modal
   *
   * @param label - Command label that was clicked.
   */
  const handleCommandClick = useCallback(
    (label: string) => {
      try {
        switch (label) {
          case 'New agent': {
            const event = new CustomEvent('add-block-from-toolbar', {
              detail: { type: 'agent', enableTriggerMode: false },
            })
            window.dispatchEvent(event)
            return
          }
          case 'Logs': {
            router.push(`/workspace/${workspaceId}/logs`)
            return
          }
          case 'Search blocks': {
            openSearchModal()
            return
          }
          default:
            logger.warn('Unknown command label clicked in command list', { label })
        }
      } catch (error) {
        logger.error('Failed to handle command click in command list', { error, label })
      }
    },
    [router, workspaceId, openSearchModal]
  )

  /**
   * Handle drag-over events from the toolbar.
   *
   * When a toolbar item is dragged over the command list, mark the drop as valid
   * so the browser shows the appropriate drop cursor. Only reacts to toolbar
   * drags that carry the expected JSON payload.
   *
   * @param event - Drag event from the browser.
   */
  const handleDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types.includes('application/json')) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }, [])

  /**
   * Handle drops of toolbar items onto the command list.
   *
   * This forwards the drop information (block type and cursor position)
   * to the workflow canvas via a custom event. The workflow component
   * then reuses its existing drop logic to place the block precisely
   * under the cursor, including container/subflow handling.
   *
   * @param event - Drop event from the browser.
   */
  const handleDrop = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types.includes('application/json')) {
      return
    }

    event.preventDefault()

    try {
      const raw = event.dataTransfer.getData('application/json')
      if (!raw) return

      const data = JSON.parse(raw) as { type?: string; enableTriggerMode?: boolean }
      if (!data?.type || data.type === 'connectionBlock') return

      const overlayDropEvent = new CustomEvent('toolbar-drop-on-empty-workflow-overlay', {
        detail: {
          type: data.type,
          enableTriggerMode: data.enableTriggerMode ?? false,
          clientX: event.clientX,
          clientY: event.clientY,
        },
      })

      window.dispatchEvent(overlayDropEvent)
    } catch (error) {
      logger.error('Failed to handle drop on command list', { error })
    }
  }, [])

  return (
    <div
      ref={preventZoomRef}
      className='pointer-events-none absolute inset-0 mb-[50px] flex items-center justify-center'
    >
      <div
        className='pointer-events-auto flex flex-col gap-2'
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {/* Logo */}
        <div className='mb-5 flex justify-center'>
          <Image
            src='/logo/b&w/text/b&w.svg'
            alt='Sim'
            width={99.56}
            height={48.56}
            className='opacity-70'
            style={{
              filter:
                'brightness(0) saturate(100%) invert(69%) sepia(0%) saturate(0%) hue-rotate(202deg) brightness(94%) contrast(89%)',
            }}
          />
        </div>

        {commands.map((command) => {
          const Icon = command.icon
          const shortcuts = Array.isArray(command.shortcut) ? command.shortcut : [command.shortcut]
          return (
            <div
              key={command.label}
              role='button'
              tabIndex={0}
              className={cn(
                'group flex cursor-pointer items-center justify-between gap-16 rounded-md',
                focusRingClass
              )}
              onClick={() => handleCommandClick(command.label)}
              onKeyDown={(event) =>
                handleKeyboardActivation(event, () => handleCommandClick(command.label))
              }
            >
              {/* Left side: Icon and Label */}
              <div className='flex items-center gap-2'>
                <Icon className='size-4 text-[var(--text-tertiary)] group-hover:text-[var(--text-primary)]' />
                <span className='text-sm text-[var(--text-tertiary)] group-hover:text-[var(--text-primary)]'>
                  {command.label}
                </span>
              </div>

              {/* Right side: Keyboard Shortcut */}
              <div className='flex items-center gap-1'>
                <Button
                  className='min-w-6.5 py-0.75 text-caption group-hover:-translate-y-0.5 group-hover:text-[var(--text-primary)] group-hover:shadow-kbd hover-hover:translate-y-0 hover-hover:text-[var(--text-tertiary)] hover-hover:shadow-kbd-sm'
                  variant='3d'
                >
                  <span>{primaryModifier}</span>
                </Button>
                {shortcuts.map((shortcut) => (
                  <Button
                    key={shortcut}
                    className='w-6.5 py-0.75 text-caption group-hover:-translate-y-0.5 group-hover:text-[var(--text-primary)] group-hover:shadow-kbd hover-hover:translate-y-0 hover-hover:text-[var(--text-tertiary)] hover-hover:shadow-kbd-sm'
                    variant='3d'
                  >
                    {shortcut}
                  </Button>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
