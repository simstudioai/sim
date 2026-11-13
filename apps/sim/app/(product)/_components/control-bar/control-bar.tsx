import type { ReactNode } from 'react'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import styles from '@/app/(product)/_components/control-bar/control-bar.module.css'

interface ControlBarProps {
  /** The page's search, filling the leading edge, or keeping a field's width beside a trail. */
  search?: ReactNode
  /** Where the reader is: the breadcrumb trail, to the right of search. */
  trail?: ReactNode
  /** A choice or label on the leading edge, at its text width as Home's period is. */
  leading?: ReactNode
  /** Filters, sort, status text and actions, toward the trailing edge. */
  children?: ReactNode
}

/**
 * The control bar (docs/platform-brief.md L367–377): page-level search, filters, sort and actions
 * beneath the tabs. Its controls' surfaces reach `--padding-control` past the text edge, as rows'
 * do, so the search icon and every label sit on the page's text edge.
 */
export function ControlBar({ search, trail, leading, children }: ControlBarProps) {
  return (
    <PageOverflow>
      <div className={styles.controls}>
        {(search || trail || leading) && (
          <div className={styles.leading} data-trail={trail ? '' : undefined}>
            {search && <div className={styles.search}>{search}</div>}
            {trail && <div className={styles.trail}>{trail}</div>}
            {leading}
          </div>
        )}
        {children && <div className={styles.actions}>{children}</div>}
      </div>
    </PageOverflow>
  )
}
