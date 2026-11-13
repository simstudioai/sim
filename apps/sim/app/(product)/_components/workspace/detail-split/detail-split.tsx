'use client'

import { type ReactNode, useRef } from 'react'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { FailureNotice } from '@sim/emcn/status'
import { PageColumn } from '@sim/emcn-platform/page-column'
import { PanelResizer } from '@/app/(product)/_components/panel-resizer/panel-resizer'
import { DirectoryBack } from '@/app/(product)/_components/resource-directory/resource-directory'
import styles from '@/app/(product)/_components/workspace/detail-split/detail-split.module.css'
import { useWorkspacePageTab } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import { useListReturn } from '@/app/(product)/_components/workspace/workspace-session/workspace-session'

interface DetailSplitProps {
  /** Where Back returns: the list, with its search, filters and sort. */
  back: { href: string; label: string }
  /** Decisions and other record actions, at the end of Back's row. */
  actions?: ReactNode
  /** Names the scrolling reading column for assistive technology. */
  label: string
  /** Beside the reading column: the record's facts, or the data of the part selected in it. Nothing renders no rail. */
  rail?: ReactNode
  railLabel: string
  /** An inspector holds payloads and takes a larger share than a facts lane. */
  railKind?: 'facts' | 'inspector'
  /** The record's read; anything but ready replaces the split, never Back. */
  read?: WorkspaceRead
  /** A reading column that scrolls, or an embedded editor that fills the working area and scrolls itself. */
  content?: 'reading' | 'editor'
  /** The reading column, which alone scrolls, or the editor that fills it. */
  children: ReactNode
}

const READY: WorkspaceRead = { status: 'ready' }

/**
 * A record's details beside its rail. Back and the actions share one pinned row; the record's own
 * identifiers belong in its facts. The reading column and the rail each scroll, fading at whichever
 * edge has more, and the rail's line spans only its content, from its first line to its last
 * (docs/platform-brief.md L643). A facts rail keeps a narrow lane; an inspector, which holds
 * payloads, takes a larger share; either widens from its edge (L647). On a narrow screen the record
 * scrolls as one, with facts above the reading column and an inspector below it.
 */
export function DetailSplit({
  back,
  actions,
  label,
  rail,
  railLabel,
  railKind = 'facts',
  read = READY,
  content = 'reading',
  children,
}: DetailSplitProps) {
  const railFrame = useRef<HTMLDivElement>(null)
  const reading = useScrollEdges<HTMLDivElement>('vertical')
  const aside = useScrollEdges<HTMLElement>('vertical')
  const stack = useScrollEdges<HTMLDivElement>('vertical')
  const returnToList = useListReturn()
  const inPageTab = useWorkspacePageTab()
  const ready = read.status === 'ready'
  return (
    <PageColumn>
      <main className={styles.record}>
        {(!inPageTab || (ready && actions)) && (
          <div className={styles.bar}>
            {!inPageTab && <DirectoryBack href={back.href} onNavigate={returnToList} />}
            {ready && actions && <div className={styles.actions}>{actions}</div>}
          </div>
        )}
        {read.status === 'error' && (
          <FailureNotice message={read.message} retrying={read.retrying} onRetry={read.onRetry} />
        )}
        {ready && (
          <div className={styles.frame}>
            <div ref={stack} className={styles.split}>
              <div
                ref={reading}
                className={styles.reading}
                data-content={content}
                role='region'
                aria-label={label}
              >
                <div className={styles.content} data-content={content}>
                  {children}
                </div>
              </div>
              {rail && (
                <div ref={railFrame} className={styles.railFrame} data-kind={railKind}>
                  <aside ref={aside} className={styles.rail} aria-label={railLabel}>
                    {rail}
                  </aside>
                  <div className={styles.edge}>
                    <PanelResizer
                      label='Resize details panel'
                      storageKey={`sim-platform-${railKind}-rail-width`}
                      side='start'
                      panel={() => railFrame.current}
                      layout={{
                        apply: (width) => {
                          railFrame.current?.style.setProperty('inline-size', `${width}px`)
                          railFrame.current?.style.setProperty('max-inline-size', 'none')
                        },
                        reset: () => {
                          railFrame.current?.style.removeProperty('inline-size')
                          railFrame.current?.style.removeProperty('max-inline-size')
                        },
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </PageColumn>
  )
}

interface DetailSectionProps {
  title: string
  children: ReactNode
}

/** A titled block in the reading column. */
export function DetailSection({ title, children }: DetailSectionProps) {
  return (
    <section className={styles.section} aria-label={title}>
      <h2 data-type='T042'>{title}</h2>
      {children}
    </section>
  )
}
