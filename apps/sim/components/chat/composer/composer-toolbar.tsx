'use client'

import type { ReactNode, RefObject } from 'react'
import { cn } from '@sim/emcn'

interface ComposerToolbarProps {
  /** The controls at the start: the attach `+` first, on the text's edge. */
  leading: ReactNode
  /** Controls before the submit button (effort, voice). */
  trailing?: ReactNode
  submit?: ReactNode
  /** An inline editor between the two groups (the Search field); it wraps above them once `expanded`. */
  editor?: ReactNode
  expanded?: boolean
  leadingRef?: RefObject<HTMLDivElement | null>
  trailingRef?: RefObject<HTMLDivElement | null>
}

/**
 * The control row every composer shares: leading controls, then the trailing ones and the submit
 * button at the end. Its `input-toolbar` container lets a control collapse in a narrow composer.
 * On a touch phone the controls space out so each invisible 44px hit area stays off its neighbour.
 */
export function ComposerToolbar({
  leading,
  trailing,
  submit,
  editor,
  expanded = false,
  leadingRef,
  trailingRef,
}: ComposerToolbarProps) {
  return (
    <div
      className={
        editor
          ? '@container/input-toolbar grid grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-x-2'
          : '@container/input-toolbar flex flex-wrap items-center justify-between gap-y-1'
      }
    >
      <div
        ref={leadingRef}
        className={cn(
          'flex min-h-7.5 shrink-0 items-center gap-0.5 max-md:pointer-coarse:gap-3.5',
          editor && 'col-start-1',
          editor && (expanded ? 'row-start-2' : 'row-start-1')
        )}
      >
        {leading}
      </div>
      {editor && (
        <div
          className={cn('row-start-1 min-w-0', expanded ? 'col-span-3 col-start-1' : 'col-start-2')}
        >
          {editor}
        </div>
      )}
      <div
        ref={trailingRef}
        className={cn(
          'ml-auto flex min-h-7.5 shrink-0 items-center gap-0.5 @max-[280px]/input-toolbar:gap-0 max-md:pointer-coarse:gap-3.5',
          editor && 'col-start-3',
          editor && (expanded ? 'row-start-2' : 'row-start-1')
        )}
      >
        {trailing}
        {submit}
      </div>
    </div>
  )
}
