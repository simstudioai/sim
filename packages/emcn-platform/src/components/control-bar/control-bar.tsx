import type { ReactNode } from 'react'
import styles from '#platform/components/control-bar/control-bar.module.css'
import { PageOverflow } from '#platform/components/page-column/page-column'

interface ControlBarProps {
  /** The page's search, one width on every page, as a data table's is. */
  search?: ReactNode
  /** Where the reader is: the breadcrumb trail, to the right of search. */
  trail?: ReactNode
  /** What the content is narrowed to, such as applied filters as chips, scrolling on the leading edge. */
  leading?: ReactNode
  /** Filters, sort, status text and actions, toward the trailing edge. */
  children?: ReactNode
}

/**
 * The control bar (docs/platform-brief.md L367–377): page-level search, filters, sort and actions
 * beneath the tabs, composed from the data table's toolbar so both keep one search width and one row
 * of quiet buttons. Its controls' surfaces reach `--padding-control` past the text edge, as rows'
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
