'use client'

import type { ReactNode } from 'react'
import { MENU_STYLES } from '#menu-styles'
import { RefreshCw } from '../../icons'
import { cn } from '../../lib/cn'
import { Spinner } from '../spinner/spinner'
import { DropdownMenuItem } from './dropdown-menu'

/** What a menu or picker shows until its rows arrive: one unworded spinner row, announced as a status. */
export function MenuLoadingRow() {
  return (
    <div role='status' className={MENU_STYLES.loading}>
      <Spinner />
      <span className='sr-only'>Loading</span>
    </div>
  )
}

/** Why a menu's or picker's rows did not arrive, in a heading's place above its `Try again` row. */
export function MenuErrorLine({ children }: { children: ReactNode }) {
  return (
    <div role='alert' className={MENU_STYLES.error}>
      {children}
    </div>
  )
}

/** `Try again` as a row of a list that is not a Radix menu (the Combobox listbox). */
export function MenuRetryRow({ onRetry }: { onRetry: () => void }) {
  return (
    <button
      type='button'
      className={cn(
        MENU_STYLES.rowLayout,
        MENU_STYLES.sizes.md.className,
        'w-full text-left text-[var(--text-body)] outline-none hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)]'
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation()
        onRetry()
      }}
    >
      <RefreshCw className='size-4 shrink-0 text-[var(--text-icon)]' />
      Try again
    </button>
  )
}

interface DropdownMenuStatusProps {
  /** The rows are being read: one unworded spinner row. */
  loading?: boolean
  /** Why the read failed: the line over a `Try again` row. */
  error?: string | null
  /** Re-reads the rows. The `Try again` row keeps the menu open. */
  onRetry?: () => void
  /** The menu's rows, shown once the read settles without an error. */
  children?: ReactNode
}

/**
 * A menu's loading and failure states in place of its rows: a spinner row while `loading`,
 * then on `error` the reason over a `Try again` row (when `onRetry` is given), else `children`.
 */
export function DropdownMenuStatus({ loading, error, onRetry, children }: DropdownMenuStatusProps) {
  if (loading) return <MenuLoadingRow />
  if (!error) return <>{children}</>
  return (
    <>
      <MenuErrorLine>{error}</MenuErrorLine>
      {onRetry && (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            onRetry()
          }}
        >
          <RefreshCw />
          Try again
        </DropdownMenuItem>
      )}
    </>
  )
}
