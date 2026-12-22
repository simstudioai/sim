import type { ReactNode } from 'react'
import styles from '#platform/components/control-bar/control-bar.module.css'
import { PageOverflow } from '#platform/components/page-column/page-column'

interface ControlBarProps {
  /** The page's search, one width on every page, as a data table's is. */
  search?: ReactNode
  /** What the content is narrowed to, such as applied filters as chips, scrolling on the leading edge. */
  leading?: ReactNode
  /** Buttons for moving through what is open, such as a file's pages: the actions wrap before one is cut. */
  start?: ReactNode
  /** Filters, sort, status text and actions, toward the trailing edge. */
  children?: ReactNode
}

/**
 * The control bar (docs/platform-brief.md L367–377): page-level search, filters, sort and actions
 * beneath the tabs, composed from the data table's toolbar so both keep one search width and one row
 * of quiet buttons. Its controls' surfaces reach `--padding-control` past the text edge, as rows'
 * do, so the search icon and every label sit on the page's text edge.
 */
export function ControlBar({ search, leading, start, children }: ControlBarProps) {
  return (
    <PageOverflow>
      <div className={styles.controls}>
        {(search || leading) && (
          <div className={styles.leading}>
            {search && <div className={styles.search}>{search}</div>}
            {leading}
          </div>
        )}
        {start && <div className={styles.start}>{start}</div>}
        {children && <div className={styles.actions}>{children}</div>}
      </div>
    </PageOverflow>
  )
}
