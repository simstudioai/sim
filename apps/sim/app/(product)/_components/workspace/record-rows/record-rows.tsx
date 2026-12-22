'use client'

import { Children, type ReactNode } from 'react'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import styles from '@/app/(product)/_components/workspace/record-rows/record-rows.module.css'

interface RecordRowsProps {
  /** Names the list for assistive technology; the panel or dialog it sits in already has a title. */
  label: string
  /** Shown in place of the rows once the list is read and holds none. */
  empty: string
  /** Scrolls the rows on their own, for a dialog whose fields and footer stay in view. */
  bounded?: boolean
  /** `ActivityRow`s. */
  children: ReactNode
}

/** The rows a side panel or a dialog lists, their marks on its text edge. */
export function RecordRows({ label, empty, bounded, children }: RecordRowsProps) {
  const edges = useScrollEdges<HTMLUListElement>()
  if (Children.count(children) === 0)
    return (
      <p className={styles.empty} data-type='T043'>
        {empty}
      </p>
    )
  return (
    <PageOverflow>
      <ul
        ref={bounded ? edges : undefined}
        className={styles.rows}
        data-bounded={bounded || undefined}
        aria-label={label}
      >
        {children}
      </ul>
    </PageOverflow>
  )
}
