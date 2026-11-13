'use client'

import { Children, isValidElement, type ReactNode } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { ActivityRow } from '#emcn/components/activity-row/activity-row'
import { Icon } from '#emcn/components/icon/icon'
import { ScrollArea } from '#emcn/components/scroll-area/scroll-area'
import styles from '#emcn/components/section/section.module.css'

/**
 * A titled group: a header with optional actions, then a list of buttons or rows
 * (docs/platform-brief.md L133–137). The header sits `--gap-heading` above the list and the items
 * `--gap-item` apart. A section always renders, even empty, and never truncates its list behind
 * "see more" (L169): the list scrolls.
 */
interface SectionProps {
  label: string
  /**
   * Buttons on the header's right (L137), sized with the header: `size='sm'` buttons in an `sm`
   * header, default buttons in a default one (L427).
   */
  actions?: ReactNode
  /** Collapsible sections show a chevron on header hover (L137). Omit for fixed sections. */
  collapse?: { open: boolean; onOpenChange: (open: boolean) => void }
  /** `list` stacks items; `row` scrolls them horizontally (L313); `columns` lays them in two (L387). */
  layout?: 'list' | 'row' | 'columns'
  /** The header's text size: `sm` in the sidebar, default on pages and for Recents (L421, L427). */
  size?: 'sm' | 'default'
  /** Text shown where the first item would be, at a button's position, when the section has none (L389). */
  empty: string
  children?: ReactNode
}

export function Section({
  label,
  actions,
  collapse,
  layout = 'list',
  size = 'sm',
  empty,
  children,
}: SectionProps) {
  const entries = Children.toArray(children)
  // Activity rows are list items, so their section is a list; a section of buttons is a group.
  const rows = entries.some((entry) => isValidElement(entry) && entry.type === ActivityRow)
  const list = rows ? (
    <ul className={styles.items} data-layout={layout}>
      {children}
    </ul>
  ) : (
    <div className={styles.items} data-layout={layout}>
      {children}
    </div>
  )
  const items = entries.length ? (
    layout === 'row' ? (
      // The section is the region named `label`; its lane takes its own name, never a second one.
      <ScrollArea label={`${label} list`} axis='horizontal' hideScrollbar>
        {list}
      </ScrollArea>
    ) : (
      list
    )
  ) : (
    <p className={styles.empty}>{empty}</p>
  )
  const header = (title: ReactNode) => (
    <div className={styles.header} data-size={size}>
      {title}
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  )
  if (!collapse)
    return (
      <section className={styles.section} aria-label={label}>
        {header(<h2 className={styles.title}>{label}</h2>)}
        {items}
      </section>
    )
  return (
    <Collapsible.Root
      className={styles.section}
      open={collapse.open}
      onOpenChange={collapse.onOpenChange}
      render={<section aria-label={label} />}
    >
      {header(
        <Collapsible.Trigger className={styles.title} data-collapsible=''>
          {label}
          <span className={styles.chevron} aria-hidden>
            <Icon name={collapse.open ? 'I051' : 'I090'} />
          </span>
        </Collapsible.Trigger>
      )}
      <Collapsible.Panel className={styles.panel}>{items}</Collapsible.Panel>
    </Collapsible.Root>
  )
}
