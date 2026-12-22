'use client'

import { Button } from '#emcn/components/button/button'
import styles from '#emcn/components/scroll-area/scroll-area.module.css'
import { type LoadMoreState, useLoadMore } from '#emcn/components/scroll-area/use-load-more'
import { Spinner } from '#emcn/components/status/status'

interface LoadMoreFooterProps {
  state: LoadMoreState
}

/** The end of a paged list: requests the next page on arrival, on a spinner, and offers Retry. */
export function LoadMoreFooter({ state }: LoadMoreFooterProps) {
  const sentinel = useLoadMore(state)
  const retry = state.onRetry ?? state.onLoadMore
  return (
    <>
      <div ref={sentinel} aria-hidden='true' />
      {state.error ? (
        <div className={styles.loadStatus} data-type='T043' role='alert'>
          {state.error}
          {retry && (
            <Button size='sm' iconLeft='I055' onClick={retry}>
              Retry
            </Button>
          )}
        </div>
      ) : (
        state.loading && (
          <div className={styles.loadStatus} role='status'>
            <Spinner />
            <span data-visually-hidden>Loading</span>
          </div>
        )
      )}
    </>
  )
}
