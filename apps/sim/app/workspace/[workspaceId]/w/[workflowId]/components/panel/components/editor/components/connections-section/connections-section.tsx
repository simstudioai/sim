import type { ReactNode } from 'react'
import { cn, PanelResizer, type PanelResizerKey } from '@sim/emcn'
import { DisclosureToggle } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/disclosure-toggle'
import { EDITOR_CONNECTIONS_HEIGHT } from '@/stores/constants'

interface ConnectionsSectionProps {
  height: number
  isResizing: boolean
  /** Collapsed to the header: the toggle expands instead of collapsing. */
  isAtMinHeight: boolean
  onResizePointerDown: (event: React.PointerEvent<HTMLElement>) => void
  /** An arrow or Home/End key on the focused resize handle. */
  onResizeStep: (key: PanelResizerKey) => void
  onToggleCollapsed: () => void
  children: ReactNode
}

/**
 * The resizable, collapsible Connections section at the foot of the block editors (live and
 * preview). The caller owns the height and the content.
 */
export function ConnectionsSection({
  height,
  isResizing,
  isAtMinHeight,
  onResizePointerDown,
  onResizeStep,
  onToggleCollapsed,
  children,
}: ConnectionsSectionProps) {
  return (
    <div
      className={cn(
        'flex shrink-0 flex-col overflow-hidden border-t border-[var(--border)]',
        !isResizing && 'transition-[height] duration-100 ease-out'
      )}
      style={{ height: `${height}px` }}
    >
      <div className='relative'>
        <PanelResizer
          orientation='horizontal'
          aria-label='Resize connections'
          value={height}
          aria-valuemin={EDITOR_CONNECTIONS_HEIGHT.MIN}
          aria-valuemax={EDITOR_CONNECTIONS_HEIGHT.MAX}
          onStep={onResizeStep}
          onPointerDown={onResizePointerDown}
          className='absolute -top-1 right-0 left-0 z-30 h-2'
        />
      </div>

      <div className='flex shrink-0 px-2.5 py-1.25'>
        <DisclosureToggle
          label='Connections'
          expanded={!isAtMinHeight}
          onToggle={onToggleCollapsed}
        />
      </div>

      <div className='flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-2'>{children}</div>
    </div>
  )
}
