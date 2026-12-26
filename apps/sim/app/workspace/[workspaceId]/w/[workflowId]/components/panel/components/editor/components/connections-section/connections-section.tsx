import type { ReactNode } from 'react'
import { cn, focusRingClass, PanelResizer, type PanelResizerKey } from '@sim/emcn'
import { ChevronUp } from '@sim/emcn/icons'
import { EDITOR_CONNECTIONS_HEIGHT } from '@/stores/constants'

interface ConnectionsSectionProps {
  height: number
  isResizing: boolean
  /** Collapsed to the header: the toggle expands instead of collapsing. */
  isAtMinHeight: boolean
  onResizeMouseDown: (event: React.MouseEvent) => void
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
  onResizeMouseDown,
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
          onMouseDown={onResizeMouseDown}
          className='absolute -top-1 right-0 left-0 z-30 h-2'
        />
      </div>

      <div
        className={cn(
          'flex shrink-0 cursor-pointer items-center gap-2 px-2.5 py-1.25',
          focusRingClass
        )}
        onClick={onToggleCollapsed}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onToggleCollapsed()
          }
        }}
        role='button'
        tabIndex={0}
        aria-label={isAtMinHeight ? 'Expand connections' : 'Collapse connections'}
      >
        <ChevronUp
          className={cn('size-3.5 transition-transform', !isAtMinHeight && 'rotate-180')}
        />
        <div className='text-control text-[var(--text-primary)]'>Connections</div>
      </div>

      <div className='flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-2'>{children}</div>
    </div>
  )
}
