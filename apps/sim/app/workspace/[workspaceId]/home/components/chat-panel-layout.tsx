'use client'

import type {
  FocusEventHandler,
  KeyboardEventHandler,
  PointerEventHandler,
  ReactNode,
  Ref,
} from 'react'
import { Button, cn } from '@sim/emcn'
import { ArrowLeft, PanelLeft } from '@sim/emcn/icons'
import { RESOURCE_HEADER_CLASSES } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'

interface ChatPanelLayoutProps {
  /** The whole chat area, conversation and panel together. */
  ref?: Ref<HTMLDivElement>
  children: ReactNode
  header?: ReactNode
  panel: ReactNode
  collapsed: boolean
  /** The panel holds nothing; on a phone, where the navigation toggle already sits above, its own toggle hides. */
  empty?: boolean
  label: string
  activityCount?: number
  onToggle: () => void
  onResize: PointerEventHandler<HTMLDivElement>
  onResizeKeyDown: KeyboardEventHandler<HTMLDivElement>
  /** Reports the panel's current width and bounds on the divider's `aria-value*`. */
  onResizeFocus: FocusEventHandler<HTMLDivElement>
}

/**
 * Shared resize handle and collapse control for resources and Search results.
 *
 * The handle straddles the panel's left edge, reaching `--chat-panel-divider-reach`
 * to each side. The variable is unset below `md`, where the handle is hidden.
 */
export function ChatPanelLayout({
  ref,
  children,
  header,
  panel,
  collapsed,
  empty = false,
  label,
  activityCount = 0,
  onToggle,
  onResize,
  onResizeKeyDown,
  onResizeFocus,
}: ChatPanelLayoutProps) {
  const toggleLabel = `${collapsed ? 'Expand' : 'Collapse'} ${label}${
    collapsed && activityCount > 0
      ? `, ${activityCount} resource${activityCount === 1 ? '' : 's'} updated`
      : ''
  }`
  return (
    <div
      ref={ref}
      className={cn(
        'relative flex h-full min-h-0 min-w-0 bg-[var(--bg)] md:[--chat-panel-divider-reach:4px]',
        RESOURCE_HEADER_CLASSES.layout
      )}
    >
      <div
        className={cn(
          header ? 'flex min-h-0 min-w-0 flex-1 flex-col md:min-w-[min(480px,50%)]' : 'contents',
          !collapsed && 'max-md:hidden'
        )}
      >
        {header && <div className={RESOURCE_HEADER_CLASSES.content}>{header}</div>}
        {children}
      </div>
      {!collapsed && (
        <div className='relative z-20 w-0 flex-none max-md:hidden'>
          <div
            className='absolute inset-y-0 -left-[var(--chat-panel-divider-reach)] w-[calc(var(--chat-panel-divider-reach)*2)] cursor-ew-resize touch-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--brand-blue)]'
            role='separator'
            tabIndex={0}
            aria-orientation='vertical'
            aria-label={`Resize ${label}`}
            onPointerDown={onResize}
            onKeyDown={onResizeKeyDown}
            onFocus={onResizeFocus}
          />
        </div>
      )}
      {panel}
      <div
        className={cn(
          'z-30 max-md:w-[var(--resource-header-toggle-hit-size)] max-md:justify-center',
          RESOURCE_HEADER_CLASSES.overlay,
          RESOURCE_HEADER_CLASSES.endPosition,
          collapsed && empty && 'max-md:hidden'
        )}
      >
        <Button
          variant='ghost'
          size={null}
          type='button'
          onClick={onToggle}
          className="relative size-[var(--resource-header-toggle-size)] rounded-md after:absolute after:top-1/2 after:left-1/2 after:size-[var(--resource-header-toggle-hit-size)] after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] hover-hover:bg-[var(--surface-hover)]"
        >
          <span className={cn('sr-only', !collapsed && 'max-md:hidden')}>{toggleLabel}</span>
          {!collapsed && <span className='sr-only hidden max-md:block'>Back to chat</span>}
          <span className='relative'>
            {!collapsed && (
              <ArrowLeft className='hidden size-4 text-[var(--text-icon)] max-md:block' />
            )}
            <PanelLeft
              className={cn(
                'size-4 -scale-x-100 text-[var(--text-icon)]',
                !collapsed && 'max-md:hidden'
              )}
            />
            {collapsed && activityCount > 0 && (
              <span
                aria-hidden='true'
                className='absolute -top-0.5 -right-0.5 size-2 rounded-full bg-[var(--brand-blue)]'
              />
            )}
          </span>
        </Button>
      </div>
    </div>
  )
}

interface ChatPanelContentProps {
  children: ReactNode
  ref?: Ref<HTMLDivElement>
  collapsed: boolean
  className?: string
  onInteraction?: () => void
}

/**
 * The width element measured by the shared divider and native resource surfaces.
 *
 * A native surface (the browser's page) draws above every renderer element, so it
 * insets itself by `--chat-panel-native-inset`: the divider handle's reach past this
 * element's left border. Unset when there is no handle.
 */
export function ChatPanelContent({
  children,
  ref,
  collapsed,
  className,
  onInteraction,
}: ChatPanelContentProps) {
  return (
    <div
      ref={ref}
      data-mothership-panel=''
      onPointerDownCapture={onInteraction}
      onKeyDownCapture={onInteraction}
      inert={collapsed}
      className={cn(
        'relative z-10 flex h-full flex-col overflow-hidden border-[var(--border)] bg-[var(--bg)] transition-[width,min-width,border-width] duration-200 [transition-timing-function:cubic-bezier(0.25,0.1,0.25,1)] motion-reduce:transition-none max-md:absolute max-md:inset-0 max-md:w-full! max-md:min-w-0! max-md:border-l-0 max-md:transition-none',
        collapsed
          ? 'w-0 min-w-0 border-l-0 max-md:hidden'
          : 'w-1/2 border-l md:[--chat-panel-native-inset:calc(var(--chat-panel-divider-reach)-var(--border-width))]',
        '[--workspace-content-title-bar-inset:0px]',
        className
      )}
    >
      {children}
    </div>
  )
}
