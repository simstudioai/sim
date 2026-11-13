'use client'

import type { ReactNode } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { Icon } from '#emcn/components/icon/icon'
import { ScrollArea } from '#emcn/components/scroll-area/scroll-area'
import styles from '#emcn/components/section/section.module.css'

/**
 * A titled group: a header with optional small actions, then a list of buttons or rows
 * (docs/platform-brief.md L133–137). The header sits `--gap-heading` above the list and the items
 * `--gap-item` apart. A section always renders, even empty, and never truncates its list behind
 * "see more" (L169): the list scrolls. A `row` section scrolls its items horizontally and centers
 * its empty line (L313, L323).
 */
interface SectionProps {
  label: string
  /** Small buttons on the header's right (L137). */
  actions?: ReactNode
  /** Collapsible sections show a chevron on header hover (L137). Omit for fixed sections. */
  collapse?: { open: boolean; onOpenChange: (open: boolean) => void }
  /** `list` stacks items; `row` scrolls them horizontally (L313). */
  layout?: 'list' | 'row'
  /** Text shown where the first item would be when the section has none (L389); centered in a row. */
  empty: string
  children?: ReactNode
}

export function Section({
  label,
  actions,
  collapse,
  layout = 'list',
  empty,
  children,
}: SectionProps) {
  const hasItems = Array.isArray(children) ? children.some(Boolean) : Boolean(children)
  const items = hasItems ? (
    layout === 'row' ? (
      <ScrollArea label={label} axis='horizontal' hideScrollbar>
        <div className={styles.items} data-layout='row'>
          {children}
        </div>
      </ScrollArea>
    ) : (
      <div className={styles.items}>{children}</div>
    )
  ) : (
    <p className={styles.empty} data-layout={layout}>
      {empty}
    </p>
  )
  const header = (title: ReactNode) => (
    <div className={styles.header}>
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
