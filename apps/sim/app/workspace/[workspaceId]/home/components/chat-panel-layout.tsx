'use client'

import type { ReactNode, Ref } from 'react'
import { Button, cn, TabStripAction, Tooltip } from '@sim/emcn'
import { ArrowLeft, Expand, PanelLeft, Shrink, X } from '@sim/emcn/icons'
import {
  RESOURCE_HEADER_CLASSES,
  RESOURCE_TAB_ICON_CLASS,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'

interface ChatPanelLayoutProps {
  /** The whole chat area, conversation and panel together. */
  ref?: Ref<HTMLDivElement>
  children: ReactNode
  header?: ReactNode
  panel: ReactNode
  collapsed: boolean
  /** The panel takes the whole chat area and the conversation steps aside. */
  expanded: boolean
  /** The panel holds nothing; on a phone, where the navigation toggle already sits above, its opener hides. */
  empty?: boolean
  label: string
  activityCount?: number
  onOpen: () => void
}

/**
 * The chat beside its resource panel. The panel has two sizes, half the chat area or all of it,
 * so the conversation is either beside it or hidden behind it; below `md` an open panel always
 * covers the conversation. While the panel is closed its opener sits in the header's end corner,
 * marked when the agent has touched a resource since.
 */
export function ChatPanelLayout({
  ref,
  children,
  header,
  panel,
  collapsed,
  expanded,
  empty = false,
  label,
  activityCount = 0,
  onOpen,
}: ChatPanelLayoutProps) {
  const openLabel = `Open ${label}${
    activityCount > 0 ? `, ${activityCount} resource${activityCount === 1 ? '' : 's'} updated` : ''
  }`
  return (
    <div
      ref={ref}
      className={cn(
        'relative flex h-full min-h-0 min-w-0 bg-[var(--bg)]',
        RESOURCE_HEADER_CLASSES.layout
      )}
    >
      <div
        className={cn(
          header ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'contents',
          !collapsed && (expanded ? 'hidden' : 'max-md:hidden')
        )}
      >
        {header && <div className={RESOURCE_HEADER_CLASSES.content}>{header}</div>}
        {children}
      </div>
      {panel}
      {collapsed && (
        <div
          className={cn(
            'z-30 max-md:w-[var(--resource-header-toggle-hit-size)] max-md:justify-center',
            RESOURCE_HEADER_CLASSES.overlay,
            RESOURCE_HEADER_CLASSES.endPosition,
            empty && 'max-md:hidden'
          )}
        >
          <Button
            variant='quiet'
            size='icon'
            type='button'
            onClick={onOpen}
            aria-label={openLabel}
            className="relative after:absolute after:top-1/2 after:left-1/2 after:size-[var(--resource-header-toggle-hit-size)] after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']"
          >
            <span className='relative'>
              <PanelLeft className='size-4 -scale-x-100 text-[var(--text-icon)]' />
              {activityCount > 0 && (
                <span
                  aria-hidden='true'
                  className='absolute -top-0.5 -right-0.5 size-2 rounded-full bg-[var(--brand-blue)]'
                />
              )}
            </span>
          </Button>
        </div>
      )}
    </div>
  )
}

interface ChatPanelControlsProps {
  label: string
  expanded: boolean
  onToggleExpanded: () => void
  onClose: () => void
}

/**
 * The open panel's own commands at the end of its tab row: expand to the whole chat area (or
 * back to half) and close. Below `md` the panel already covers the chat, so expand hides and
 * close reads as Back.
 */
export function ChatPanelControls({
  label,
  expanded,
  onToggleExpanded,
  onClose,
}: ChatPanelControlsProps) {
  const expandLabel = expanded ? 'Restore split view' : `Expand ${label}`
  return (
    <>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <TabStripAction
            aria-label={expandLabel}
            onClick={onToggleExpanded}
            className='max-md:hidden'
          >
            {expanded ? (
              <Shrink className={RESOURCE_TAB_ICON_CLASS} />
            ) : (
              <Expand className={RESOURCE_TAB_ICON_CLASS} />
            )}
          </TabStripAction>
        </Tooltip.Trigger>
        <Tooltip.Content side='bottom'>{expandLabel}</Tooltip.Content>
      </Tooltip.Root>
      <TabStripAction aria-label={`Close ${label}`} onClick={onClose} className='max-md:hidden'>
        <X className={RESOURCE_TAB_ICON_CLASS} />
      </TabStripAction>
      <TabStripAction aria-label='Back' onClick={onClose} className='md:hidden'>
        <ArrowLeft className={RESOURCE_TAB_ICON_CLASS} />
      </TabStripAction>
    </>
  )
}

interface ChatPanelContentProps {
  children: ReactNode
  ref?: Ref<HTMLDivElement>
  collapsed: boolean
  expanded: boolean
  className?: string
  onInteraction?: () => void
}

/**
 * The panel's own box: half the chat area beside the conversation, or all of it when expanded.
 * `data-expanded` tells the browser session which share of the window the panel follows. Expanded,
 * the panel's start is where the chat header's was, so its tabs clear the navigation toggle that
 * overlays that corner on narrower screens.
 */
export function ChatPanelContent({
  children,
  ref,
  collapsed,
  expanded,
  className,
  onInteraction,
}: ChatPanelContentProps) {
  return (
    <div
      ref={ref}
      data-mothership-panel=''
      data-expanded={(!collapsed && expanded) || undefined}
      onPointerDownCapture={onInteraction}
      onKeyDownCapture={onInteraction}
      inert={collapsed}
      aria-hidden={collapsed || undefined}
      className={cn(
        'relative z-10 flex h-full flex-none flex-col overflow-hidden border-[var(--border)] bg-[var(--bg)] transition-[width,border-width] duration-200 [transition-timing-function:cubic-bezier(0.25,0.1,0.25,1)] motion-reduce:transition-none max-md:absolute max-md:inset-0 max-md:w-full! max-md:border-l-0 max-md:transition-none',
        collapsed
          ? 'w-0 border-l-0 max-md:hidden'
          : expanded
            ? 'w-full [--resource-panel-inline-start:var(--mobile-navigation-reserve,var(--resource-header-end-inset))]'
            : 'w-1/2 border-l',
        '[--workspace-content-title-bar-inset:0px]',
        className
      )}
    >
      {children}
    </div>
  )
}
