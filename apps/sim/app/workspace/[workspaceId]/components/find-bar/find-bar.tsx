'use client'

import type React from 'react'
import { memo, useRef, useState } from 'react'
import {
  Button,
  Chip,
  ChipInput,
  cn,
  DisclosureChevron,
  MENU_STYLES,
  Spinner,
  Tooltip,
} from '@sim/emcn'
import { ChevronDown, ChevronUp, Search, X } from '@sim/emcn/icons'
import { formatShortcut } from '@/lib/core/utils/platform'

const NO_MATCHES_REASON = 'No matches'

interface FindReplaceControls {
  value: string
  onChange: (value: string) => void
  onReplace: () => void
  onReplaceAll: () => void
  canReplace: boolean
  canReplaceAll: boolean
}

export interface FindBarProps {
  /** Accessible name for the input, naming the surface: "Find in table", "Find in files". */
  ariaLabel: string
  query: string
  onQueryChange: (query: string) => void
  onNext: () => void
  onPrev: () => void
  onClose: () => void
  /**
   * Adopts the typed term immediately, skipping the surface's debounce. Only
   * meaningful on a surface that debounces; omit it and Enter always steps.
   */
  onSubmit?: () => void
  /**
   * Whether the typed term has yet to be searched, so Enter should commit it
   * rather than step. Defaults to false — a surface that searches
   * synchronously is never stale.
   */
  isStale?: boolean
  /**
   * Whether the matches on screen belong to the term that was searched. False
   * while a term's own results are in flight, when the count still describes
   * the previous term and stepping through it would land on a cell the box no
   * longer names. Defaults to `!isStale`.
   */
  canNavigate?: boolean
  /** Number of matches after dropping any the current view cannot show. */
  count: number
  /** 0-based index of the active match. Ignored when `count` is 0. */
  currentIndex: number
  /** Whether the producer capped the match set. */
  truncated: boolean
  /** Whether matches are still being found, shown as a spinner over "No results". Defaults to `isStale`. */
  isLoading?: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  replace?: FindReplaceControls
  /**
   * Renders in the surrounding layout's flow instead of floating top-right over
   * the content — for a surface where a floating element would sit under a
   * native view, such as the embedded browser.
   */
  docked?: boolean
  /**
   * Floats on the page gutter at the content's top, rather than in the container's corner: for a
   * document whose page starts on the page's text edge (a file preview or editor).
   */
  onGutter?: boolean
  autoFocus?: boolean
}

/**
 * The find bar every Cmd/Ctrl+F surface shares (tables, files, ...). Purely
 * presentational and fully controlled: the surface owns the query, the match
 * model and the stepping; this renders the input, the tally and the
 * next/prev/close controls. Positioned absolutely against the nearest
 * relative container, top-right, the way an in-page find sits in Chrome,
 * unless `docked`.
 *
 * Memoized: while the bar is open it is a child of a view that re-renders on
 * scroll, hover and selection. Every prop is a primitive or a stable
 * identity, so this collapses to renders where a find value actually changed.
 */
export const FindBar = memo(function FindBar({
  ariaLabel,
  query,
  onQueryChange,
  onNext,
  onPrev,
  onClose,
  onSubmit,
  isStale = false,
  canNavigate = !isStale,
  count,
  currentIndex,
  truncated,
  isLoading = isStale,
  inputRef,
  replace,
  docked = false,
  onGutter = false,
  autoFocus,
}: FindBarProps) {
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const [showReplace, setShowReplace] = useState(false)
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      // Commit an unsearched term; otherwise step — but only once the results
      // describe it. In between (committed, still loading) Enter does nothing
      // rather than walk the previous term's matches; the surface's auto-reveal
      // lands on the first hit as soon as they arrive.
      if (isStale && onSubmit) onSubmit()
      else if (!canNavigate) return
      else if (e.shiftKey) onPrev()
      else onNext()
      return
    }
  }

  const hasQuery = query.trim().length > 0
  const hasMatches = count > 0
  const navEnabled = hasMatches && canNavigate
  const navBlockedReason = hasMatches ? 'Wait for results' : NO_MATCHES_REASON

  /** The tally holds its last value while the next result set loads — blanking
   *  it on every keystroke reads as the feature breaking rather than working. */
  function counterContent() {
    if (!hasQuery) return null
    if (hasMatches) return `${currentIndex + 1} of ${count}${truncated ? '+' : ''}`
    return isLoading ? <Spinner /> : 'No results'
  }

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- catches Escape as it bubbles from the find input inside it
    <div
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        event.preventDefault()
        onClose()
      }}
      className={cn(
        'flex flex-col gap-1',
        !docked &&
          cn(
            'absolute z-[var(--z-dropdown)] max-w-[calc(100%_-_1rem)] p-1',
            onGutter ? 'top-6 right-4 md:right-page-inline' : 'top-2 right-2',
            MENU_STYLES.surface
          ),
        replace && 'w-[min(400px,calc(100%_-_1rem))]'
      )}
    >
      <div className='flex items-center gap-1.5'>
        {replace && (
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            className='shrink-0'
            aria-label={showReplace ? 'Hide replace' : 'Show replace'}
            aria-expanded={showReplace}
            onClick={() => setShowReplace((visible) => !visible)}
          >
            <DisclosureChevron expanded={showReplace} />
          </Button>
        )}
        <ChipInput
          ref={inputRef}
          autoFocus={autoFocus}
          value={query}
          placeholder='Find'
          aria-label={ariaLabel}
          spellCheck={false}
          autoComplete='off'
          icon={Search}
          className={replace ? 'min-w-0 flex-1' : 'w-50 min-w-0'}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={handleKeyDown}
          endAdornment={
            query.length > 0 ? (
              <Button
                type='button'
                variant='ghost'
                size='icon-sm'
                edge='end'
                className='shrink-0'
                aria-label='Clear search'
                onClick={() => {
                  onQueryChange('')
                  inputRef.current?.focus()
                }}
              >
                <X className='size-3.5' />
              </Button>
            ) : undefined
          }
        />
        {/* Always mounted, reserving its width: rendering it only once there is a
          query would resize the bar on the first keystroke, and a live region
          inserted together with its text is announced unreliably. */}
        <span
          aria-live='polite'
          className='flex min-w-16 shrink-0 items-center justify-end px-1 text-caption whitespace-nowrap text-[var(--text-muted)] tabular-nums'
        >
          {counterContent()}
        </span>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <Button
              type='button'
              variant='ghost'
              size='icon-sm'
              className='shrink-0'
              aria-label='Previous match'
              disabled={!navEnabled}
              disabledReason={navBlockedReason}
              onClick={onPrev}
            >
              <ChevronUp className='size-3.5' />
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content>
            {navEnabled ? (
              <Tooltip.Shortcut keys={formatShortcut('Enter', { shift: true, primary: false })}>
                Previous match
              </Tooltip.Shortcut>
            ) : (
              navBlockedReason
            )}
          </Tooltip.Content>
        </Tooltip.Root>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <Button
              type='button'
              variant='ghost'
              size='icon-sm'
              className='shrink-0'
              aria-label='Next match'
              disabled={!navEnabled}
              disabledReason={navBlockedReason}
              onClick={onNext}
            >
              <ChevronDown className='size-3.5' />
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content>
            {navEnabled ? (
              <Tooltip.Shortcut keys={formatShortcut('Enter', { primary: false })}>
                Next match
              </Tooltip.Shortcut>
            ) : (
              navBlockedReason
            )}
          </Tooltip.Content>
        </Tooltip.Root>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <Button
              type='button'
              variant='ghost'
              size='icon-sm'
              className='shrink-0'
              aria-label='Close find'
              onClick={onClose}
            >
              <X className='size-3.5' />
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content>
            <Tooltip.Shortcut keys='Esc'>Close</Tooltip.Shortcut>
          </Tooltip.Content>
        </Tooltip.Root>
      </div>
      {replace && showReplace && (
        <div className='flex items-center gap-1.5'>
          <span aria-hidden className='w-6 shrink-0' />
          <ChipInput
            ref={replaceInputRef}
            value={replace.value}
            placeholder='Replace'
            aria-label='Replace with'
            spellCheck={false}
            autoComplete='off'
            className='min-w-0 flex-1'
            onChange={(event) => replace.onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter' && replace.canReplace) {
                event.preventDefault()
                replace.onReplace()
              }
            }}
          />
          <Chip
            size='sm'
            disabled={!replace.canReplace}
            disabledReason={NO_MATCHES_REASON}
            onClick={() => {
              replace.onReplace()
              replaceInputRef.current?.focus()
            }}
          >
            Replace
          </Chip>
          <Chip
            size='sm'
            disabled={!replace.canReplaceAll}
            disabledReason={truncated ? 'Narrow the search to replace all' : NO_MATCHES_REASON}
            aria-label='Replace all matches'
            onClick={() => {
              replace.onReplaceAll()
              replaceInputRef.current?.focus()
            }}
          >
            All
          </Chip>
        </div>
      )}
    </div>
  )
})
