'use client'

import { Children, isValidElement, type ReactNode, useId, useState } from 'react'
import { cn } from '../../lib/cn'
import { ActivityRow } from '../activity-row/activity-row'
import { DisclosureChevron } from '../chip/chevron'
import { focusRingClass } from '../chip/chrome'
import { EmptyLine } from '../empty-line/empty-line'
import { OverflowText } from '../overflow-text/overflow-text'

/**
 * A collapsible section's title row. It stretches edge to edge, so the whole rail is clickable, and
 * insets only its content: 16px, the sidebar's 8px item inset plus a row's 8px padding.
 */
const COLLAPSE_TITLE_CLASS = 'flex size-full min-w-0 items-center gap-0.5 px-4 text-left'

/**
 * A section's items: stacked 2px apart, or two-up once the `@container/section` is 40rem wide.
 * For a list that frames its rows itself but keeps a section's rhythm.
 */
export function sectionItemsClass(layout: 'list' | 'columns' = 'list') {
  return cn(
    'm-0 min-w-0 p-0',
    layout === 'columns'
      ? 'grid grid-cols-1 gap-x-4 gap-y-0.5 @min-[40rem]/section:grid-cols-2'
      : 'flex flex-col gap-0.5'
  )
}

interface SectionCollapse {
  /** Controlled open state. Omit it and the section holds its own, starting open. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /**
   * Holds the section open behind a static header with no chevron, nothing focusable: a
   * collapsed sidebar rail, where only icons show.
   */
  locked?: boolean
}

interface SectionProps {
  label: ReactNode
  /** Classes on the label, such as the sidebar's `sidebar-collapse-hide` fade. */
  labelClassName?: string
  /**
   * Quiet buttons on the header's right that act on the whole list, sized with the header:
   * small buttons in an `sm` header, default buttons in a default one. In a page header the last
   * one takes `edge='end'`, so its glyph or label sits on the rows' end edge, as the title sits on
   * their start edge. A `collapse` header already places its action (`pr-4` puts it in the rows'
   * trailing-action column, the sidebar's `SidebarRowAction`), so it takes no edge.
   */
  actions?: ReactNode
  /** `list` stacks items; `columns` lays them in two once the section is wide enough. */
  layout?: 'list' | 'columns'
  /** The header's text size: `default` on pages, `sm` in the sidebar and a resource panel. */
  size?: 'sm' | 'default'
  /**
   * The line shown where the first item would be when the section has none: `No {noun} yet`.
   * `null` only when the items are never empty or something else stands in for them (a
   * placeholder row, a load-more control).
   */
  empty: ReactNode
  /**
   * Renders the items as a list (`<ul>`). Inferred when a child is an {@link ActivityRow};
   * set it when the rows come wrapped in a component of their own.
   */
  rows?: boolean
  /**
   * Sets the header's and rows' text on the enclosing column's edge, the rows' hover fill
   * reaching 8px past it, for a section that is not framed by a card or the sidebar.
   */
  bleed?: boolean
  /**
   * A collapsible group (the sidebar's): a 28px caption header that is a disclosure button, its
   * chevron shown on hover or focus, over the items. Replaces `size`.
   */
  collapse?: SectionCollapse
  /** Layout classes for the section (its gap from the one above, positioning, an inset). */
  className?: string
  children?: ReactNode
}

/**
 * A titled group: a header (14px medium body ink on a page, the muted caption in the
 * sidebar) with optional actions in regular weight and muted ink, then a list of buttons or
 * {@link ActivityRow}s 2px apart. On a page the header is 28px tall and 4px above them; in
 * the sidebar, 8px. A section always renders, even empty:
 * its `empty` line stands where the first row would.
 */
export function Section({
  label,
  labelClassName,
  actions,
  layout = 'list',
  size = 'default',
  empty,
  rows,
  bleed = false,
  collapse,
  className,
  children,
}: SectionProps) {
  const headingId = useId()
  const contentId = useId()
  const [ownOpen, setOwnOpen] = useState(true)
  const entries = Children.toArray(children)
  const isList =
    rows ?? entries.some((entry) => isValidElement(entry) && entry.type === ActivityRow)
  const itemsClass = sectionItemsClass(layout)
  const items =
    entries.length === 0 ? (
      empty == null ? null : (
        <EmptyLine inset='row'>{empty}</EmptyLine>
      )
    ) : isList ? (
      <ul className={itemsClass}>{children}</ul>
    ) : (
      <div className={itemsClass}>{children}</div>
    )

  if (collapse) {
    const open = collapse.open ?? ownOpen
    const title = (
      <OverflowText
        label={typeof label === 'string' ? label : ''}
        focusTarget='nearest-interactive'
        className={labelClassName}
      >
        {typeof label === 'string' ? undefined : label}
      </OverflowText>
    )
    const setOpen = (next: boolean) => {
      if (collapse.open === undefined) setOwnOpen(next)
      collapse.onOpenChange?.(next)
    }
    return (
      <section
        aria-labelledby={headingId}
        className={cn('group/section flex min-w-0 flex-col', className)}
      >
        <div className='flex h-7 shrink-0 items-center max-md:pointer-coarse:h-11'>
          <h2
            id={headingId}
            className='m-0 flex h-full min-w-0 flex-1 text-caption leading-4.5 font-normal text-[var(--text-muted)]'
          >
            {collapse.locked ? (
              <span className={COLLAPSE_TITLE_CLASS}>{title}</span>
            ) : (
              <button
                type='button'
                aria-expanded={open}
                aria-controls={open ? contentId : undefined}
                onClick={() => setOpen(!open)}
                className={cn('group/toggle cursor-pointer', COLLAPSE_TITLE_CLASS, focusRingClass)}
              >
                {title}
                <DisclosureChevron
                  expanded={open}
                  className='opacity-0 group-hover/section:opacity-100 group-focus-visible/toggle:opacity-100 max-md:pointer-coarse:opacity-100'
                />
              </button>
            )}
          </h2>
          {actions != null && <div className='flex shrink-0 items-center pr-4'>{actions}</div>}
        </div>
        {(collapse.locked || open) && (
          <div id={contentId} className='pt-0.5'>
            {items}
          </div>
        )}
      </section>
    )
  }

  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        '@container/section flex min-w-0 flex-col',
        size === 'sm' ? 'gap-2' : 'gap-1',
        bleed && '-mx-2',
        className
      )}
    >
      <div
        className={cn(
          'flex items-center gap-0.5',
          size === 'sm'
            ? 'h-4.5 pl-2 text-caption leading-4.5 text-[var(--text-muted)]'
            : 'h-7 px-2 text-sm text-[var(--text-muted)]'
        )}
      >
        <h2
          id={headingId}
          className={cn(
            'm-0 min-w-0 flex-1',
            size === 'sm' ? 'text-inherit' : 'font-medium text-[var(--text-primary)]',
            labelClassName
          )}
        >
          <OverflowText label={typeof label === 'string' ? label : ''}>
            {typeof label === 'string' ? undefined : label}
          </OverflowText>
        </h2>
        {actions != null && (
          <div className={cn('flex items-center', size === 'sm' ? 'gap-0.5' : 'gap-2')}>
            {actions}
          </div>
        )}
      </div>
      {items}
    </section>
  )
}
