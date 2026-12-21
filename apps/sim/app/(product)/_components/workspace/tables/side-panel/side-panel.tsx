'use client'

import { type ReactNode, useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { OverflowText } from '@sim/emcn/overflow-text'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { useNotificationTrayClearance } from '@/app/(product)/_components/notification-tray/tray-clearance'
import { PanelResizer } from '@/app/(product)/_components/panel-resizer/panel-resizer'
import { DirectoryBack } from '@/app/(product)/_components/resource-directory/resource-directory'
import styles from '@/app/(product)/_components/workspace/tables/side-panel/side-panel.module.css'

interface SidePanelProps {
  /** The panel's heading, which also names it for assistive technology. */
  title: string
  /** A form keeps a side rail's lane; an inspector, which holds payloads and traces, takes a larger share. */
  kind: 'form' | 'inspector'
  onClose: () => void
  /** A step back to the panel's previous view: Back, before the title. */
  onBack?: () => void
  /** Actions at the foot of the panel, such as Cancel and Save, in reading order. */
  footer?: ReactNode
  children: ReactNode
}

/**
 * The table's right-hand panel for configuring a column, a workflow group or an enrichment, and for
 * reading an execution. It opens at the Logs page's rail widths, a form at a facts lane's and an
 * inspector at an inspector's, and widens from its edge as those rails do. It heads as a section
 * header does, in muted body text with a small Close, and pads `--padding-dialog` all round as a
 * dialog does. The body scrolls with edge fades, and the grid gives up the panel's width while it
 * is open, so no cell hides beneath it. The notification tray rises above the footer so it never
 * covers Save.
 */
export function SidePanel({ title, kind, onClose, onBack, footer, children }: SidePanelProps) {
  const panel = useRef<HTMLElement>(null)
  const body = useScrollEdges<HTMLDivElement>('vertical')
  const footerRef = useRef<HTMLElement>(null)
  useNotificationTrayClearance(footerRef, Boolean(footer))
  return (
    <aside ref={panel} className={styles.panel} data-kind={kind} aria-label={title}>
      <div className={styles.edge}>
        <PanelResizer
          label='Resize panel'
          storageKey={`sim-platform-table-${kind}-panel-width`}
          side='start'
          panel={() => panel.current}
          layout={{
            apply: (width) => {
              panel.current?.style.setProperty('inline-size', `${width}px`)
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
        {onBack && <DirectoryBack onBack={onBack} />}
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
