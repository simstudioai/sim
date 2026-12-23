'use client'

import type * as React from 'react'
import { cn } from '../../lib/cn'
import { focusRingClass } from '../chip/chrome'
import { OverflowText, overflowTextClipClass } from '../overflow-text/overflow-text'

interface CollapsibleCardRootProps extends React.HTMLAttributes<HTMLDivElement> {
  /** A collapsed card clips its header; an open one lets its fields' dropdowns overflow. */
  collapsed?: boolean
}

/**
 * The bordered frame of a collapsible card, holding a {@link CollapsibleCardHeader} and, while
 * open, a {@link CollapsibleCardBody}. Compose the three when the header carries its own
 * controls; otherwise use {@link CollapsibleCard}.
 */
export function CollapsibleCardRoot({
  collapsed = false,
  className,
  ...props
}: CollapsibleCardRootProps) {
  return (
    <div
      className={cn(
        'rounded-sm border border-[var(--border)]',
        collapsed ? 'overflow-hidden' : 'overflow-visible',
        className
      )}
      {...props}
    />
  )
}

interface CollapsibleCardHeaderProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  'onClick' | 'type' | 'className'
> {
  /** Whether the card is collapsed, reported as `aria-expanded`. */
  collapsed?: boolean
  /** Collapses or expands the card. */
  onToggle: () => void
  /** Controls shown after the toggle, such as Add and Delete; they never toggle the card. */
  actions?: React.ReactNode
  className?: string
}

/**
 * The card's `--surface-4` title bar: a toggle button holding the title, then any `actions` as
 * its siblings, so each control is its own tab stop and none sits inside another.
 */
export function CollapsibleCardHeader({
  collapsed = false,
  onToggle,
  actions,
  className,
  children,
  ...props
}: CollapsibleCardHeaderProps) {
  return (
    <div className={cn('flex items-center rounded-t-sm bg-[var(--surface-4)]', className)}>
      <button
        type='button'
        aria-expanded={!collapsed}
        onClick={onToggle}
        className={cn(
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-t-sm px-2.5 py-1.25 text-left',
          actions !== undefined && 'rounded-tr-none',
          focusRingClass
        )}
        {...props}
      >
        {children}
      </button>
      {actions !== undefined && (
        <div className='flex items-center gap-2 pr-2.5 pl-2'>{actions}</div>
      )}
    </div>
  )
}

/** The card's `--surface-2` fields, shown while it is open. */
export function CollapsibleCardBody({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-b-sm border-t border-[var(--border)] bg-[var(--surface-2)] px-2.5 pt-1.5 pb-2.5',
        className
      )}
      {...props}
    />
  )
}

export interface CollapsibleCardProps {
  /** Header label rendered with the standard fade-only overflow treatment. */
  title: React.ReactNode
  /** Optional trailing header content, e.g. a type `Badge`. */
  badge?: React.ReactNode
  collapsed: boolean
  /** Selection state when the header also toggles a selection. */
  selected?: boolean
  onToggleCollapse: () => void
  /** Body content, shown when expanded. */
  children: React.ReactNode
  className?: string
}

/**
 * A collapsible field card with a fade-clipped title and optional badge in its header. Shared by
 * the workflow input-mapping rows and the enrichment output-column config.
 */
export function CollapsibleCard({
  title,
  badge,
  collapsed,
  selected,
  onToggleCollapse,
  children,
  className,
}: CollapsibleCardProps) {
  return (
    <CollapsibleCardRoot collapsed={collapsed} className={className}>
      <CollapsibleCardHeader
        collapsed={collapsed}
        onToggle={onToggleCollapse}
        aria-pressed={selected}
      >
        {typeof title === 'string' || typeof title === 'number' ? (
          <OverflowText
            label={String(title)}
            className='flex-1 text-sm text-[var(--text-tertiary)]'
            focusTarget='nearest-interactive'
          />
        ) : (
          <span className={cn(overflowTextClipClass, 'flex-1 text-sm text-[var(--text-tertiary)]')}>
            {title}
          </span>
        )}
        {badge}
      </CollapsibleCardHeader>
      {!collapsed && <CollapsibleCardBody>{children}</CollapsibleCardBody>}
    </CollapsibleCardRoot>
  )
}
