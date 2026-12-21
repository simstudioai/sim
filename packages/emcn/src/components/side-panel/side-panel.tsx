'use client'

import { type ReactNode, type Ref, useRef } from 'react'
import { Button } from '#emcn/components/button/button'
import { PanelResizer } from '#emcn/components/layout/panel-resizer'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'
import styles from '#emcn/components/side-panel/side-panel.module.css'

interface SidePanelProps {
  /** The panel's heading, which also names it for assistive technology. */
  title: string
  /**
   * `rail` keeps a side rail's width, for a form; `inspector` takes the Logs inspector's share of
   * the space beside it, for payloads and traces.
   */
  width: 'rail' | 'inspector'
  /**
   * The resized width is remembered per browser under this key. Panels that replace one another in
   * one place share a key, so a step from one view to the next keeps the width.
   */
  storageKey: string
  onClose: () => void
  /** `DirectoryBack`, before the title, when the panel has a view to return to. */
  back?: ReactNode
  /** Actions at the foot of the panel, such as Cancel and Save, in reading order. */
  footer?: ReactNode
  /** The footer's element, for a caller that keeps something clear of it, such as a notification tray. */
  footerRef?: Ref<HTMLElement>
  children: ReactNode
}

/**
 * A panel docked beside the content it configures or inspects (docs/platform-brief.md L644–650),
 * which narrows to make room rather than sliding under it. It opens at the rail widths and widens
 * from its edge as the Logs and knowledge base rails do. It heads as a section header does, in
 * muted body text with a small Close, and pads `--padding-dialog` all round as a dialog does. The
 * body scrolls with edge fades. On a phone it lies over its container's end instead.
 */
export function SidePanel({
  title,
  width,
  storageKey,
  onClose,
  back,
  footer,
  footerRef,
  children,
}: SidePanelProps) {
  const panel = useRef<HTMLElement>(null)
  const body = useScrollEdges<HTMLDivElement>('vertical')
  return (
    <aside ref={panel} className={styles.panel} data-width={width} aria-label={title}>
      <div className={styles.edge}>
        <PanelResizer
          label='Resize panel'
          storageKey={storageKey}
          side='start'
          panel={() => panel.current}
          layout={{
            apply: (next) => {
              panel.current?.style.setProperty('inline-size', `${next}px`)
              panel.current?.style.setProperty('max-inline-size', '100%')
            },
            reset: () => {
              panel.current?.style.removeProperty('inline-size')
              panel.current?.style.removeProperty('max-inline-size')
            },
          }}
        />
      </div>
      <header className={styles.header}>
        {back}
        <h2 className={styles.title} data-type='T043'>
          <OverflowText text={title} />
        </h2>
        <Button label='Close' size='sm' iconLeft='I105' onClick={onClose} />
      </header>
      <div ref={body} className={styles.body}>
        {children}
      </div>
      {footer && (
        <footer ref={footerRef} className={styles.footer}>
          {footer}
        </footer>
      )}
    </aside>
  )
}

interface SidePanelSectionProps {
  /** A caption above the section's fields; omitted for a section that needs none. */
  title?: string
  children: ReactNode
}

/**
 * A group of related fields in the panel body, `--gap-section` from its neighbors. Its caption is
 * a section header, `--gap-icon` above the first field, and the fields stand `--gap-form` apart.
 */
export function SidePanelSection({ title, children }: SidePanelSectionProps) {
  return (
    <section className={styles.section}>
      {title && (
        <h3 className={styles.sectionTitle} data-type='T052'>
          {title}
        </h3>
      )}
      <div className={styles.fields}>{children}</div>
    </section>
  )
}

interface SidePanelNoteProps {
  children: ReactNode
}

/** Supporting copy in the panel body, such as an empty result or what a section does not need. */
export function SidePanelNote({ children }: SidePanelNoteProps) {
  return (
    <p className={styles.note} data-type='T043'>
      {children}
    </p>
  )
}
