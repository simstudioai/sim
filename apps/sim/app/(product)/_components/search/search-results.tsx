'use client'

import type { KeyboardEvent } from 'react'
import { ControlRow } from '@sim/emcn/button/control-row'
import { EmptyState } from '@sim/emcn/empty-state'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import Link from 'next/link'
import styles from '@/app/(product)/_components/search/search.module.css'
import { SourceRow } from '@/app/(product)/_components/search/source-row'
import type { SearchResultsData } from '@/app/(product)/_lib/data/models/search'

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>('[data-source-link]')]
  const index = links.indexOf(document.activeElement as HTMLAnchorElement)
  const next = links[index + (event.key === 'ArrowDown' ? 1 : -1)]
  if (next) {
    event.preventDefault()
    next.focus()
  }
}

export function SearchResults({ results }: { results: SearchResultsData }) {
  const { status, rows } = results
  return (
    <div className={styles.results} aria-busy={status === 'searching' || status === 'updating'}>
      {status === 'needs-range' && <p className={styles.note}>Choose the days to search.</p>}
      {status === 'error' && (
        <FailureNotice message='Search couldn’t run.' onRetry={results.retry} />
      )}
      {results.empty && !results.noApps && <EmptyState title='No matching results' />}
      {results.noApps && (
        <InlineNotice
          message='No connected apps are available for this search.'
          action={
            <ControlRow
              render={<Link href={results.noApps.href} />}
              label='Connect apps'
              trailingIcon='I030'
            />
          }
        />
      )}
      {results.someAppsUnavailable && (
        <InlineNotice
          intent='warning'
          message='Some apps couldn’t be searched. Showing available results.'
        />
      )}
      {results.partial && (
        <InlineNotice
          intent='warning'
          message='Coverage is incomplete. Narrow the query or ask Assistant to refine it.'
        />
      )}
      <PageOverflow>
        <ul
          className={styles.rows}
          aria-label='Search results'
          aria-busy={status === 'updating'}
          onKeyDown={moveFocus}
        >
          {rows.map((row) => (
            <SourceRow
              key={row.id}
              row={row}
              onOpen={results.onOpen}
              onSummarize={results.onSummarize}
            />
          ))}
        </ul>
      </PageOverflow>
    </div>
  )
}
