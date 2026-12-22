import { Children, isValidElement, type ReactNode, useId } from 'react'
import { cn } from '../../lib/cn'
import { ActivityRow } from '../activity-row/activity-row'

interface SectionProps {
  label: ReactNode
  /**
   * Quiet buttons on the header's right that act on the whole list, sized with the header:
   * small buttons in an `sm` header, default buttons in a default one.
   */
  actions?: ReactNode
  /** `list` stacks items; `columns` lays them in two once the section is wide enough. */
  layout?: 'list' | 'columns'
  /** The header's text size: `sm` in the sidebar, default on pages. */
  size?: 'sm' | 'default'
  /**
   * The line shown where the first item would be when the section has none. Omit it when the
   * section always has items, or when what follows (a load-more control) stands in for it.
   */
  empty?: ReactNode
  /**
   * Renders the items as a list (`<ul>`). Inferred when a child is an {@link ActivityRow};
   * set it when the rows come wrapped in a component of their own.
   */
  rows?: boolean
  children?: ReactNode
}

/**
 * A titled group: a header (14px medium body ink on a page, the muted caption in the
 * sidebar) with optional actions, then a list of buttons or
 * {@link ActivityRow}s 2px apart. On a page the header is 28px tall and 4px above them; in
 * the sidebar, 8px. A section always renders, even empty:
 * its `empty` line stands where the first row would.
 */
export function Section({
  label,
  actions,
  layout = 'list',
  size = 'sm',
  empty,
  rows,
  children,
}: SectionProps) {
  const headingId = useId()
  const entries = Children.toArray(children)
  const isList =
    rows ?? entries.some((entry) => isValidElement(entry) && entry.type === ActivityRow)
  const itemsClass = cn(
    'm-0 min-w-0 p-0',
    layout === 'columns'
      ? 'grid grid-cols-1 gap-x-4 gap-y-0.5 @min-[40rem]/section:grid-cols-2'
      : 'flex flex-col gap-0.5'
  )
  const items =
    entries.length === 0 ? (
      empty == null ? null : (
        <p className='m-0 flex h-[30px] items-center pl-2 text-sm text-[var(--text-muted)]'>
          {empty}
        </p>
      )
    ) : isList ? (
      <ul className={itemsClass}>{children}</ul>
    ) : (
      <div className={itemsClass}>{children}</div>
    )

  return (
    <section
      aria-labelledby={headingId}
      className={cn('@container/section flex min-w-0 flex-col', size === 'sm' ? 'gap-2' : 'gap-1')}
    >
      <div
        className={cn(
          'flex items-center gap-0.5',
          size === 'sm'
            ? 'h-[18px] pl-2 text-caption leading-[18px] text-[var(--text-muted)]'
            : 'h-7 px-2 text-sm font-medium text-[var(--text-primary)]'
        )}
      >
        <h2 id={headingId} className='m-0 min-w-0 flex-1 truncate text-inherit'>
          {label}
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
