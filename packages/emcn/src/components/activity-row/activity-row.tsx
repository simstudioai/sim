'use client'

import { cloneElement, type ReactElement, type ReactNode } from 'react'
import Link from 'next/link'
import { cn } from '../../lib/cn'
import { focusRingClass } from '../chip/chrome'
import { OverflowText } from '../overflow-text/overflow-text'

interface ActivityRowBaseProps {
  /** The 16px mark on the title's line: an icon or a logo. */
  leading?: ReactNode
  title: string
  /** The muted second line. A string fades when clipped; a node renders as given. */
  detail?: ReactNode
  /** Lets a string detail wrap instead of clipping to one line. */
  wrapDetail?: boolean
  /** Muted text (or a status tag) on the right, centered against both lines. */
  textMetadata?: ReactNode
  /** Unavailable: the title takes muted ink and a selectable row stops being a target. */
  disabled?: boolean
  /** `comfortable` for a settings list, where each row is a resource rather than a line of activity. */
  density?: 'regular' | 'comfortable'
}

/**
 * A row is selectable (it opens something and lights up on hover) or read-only. Only a read-only
 * row holds buttons on its right, friendliest last. A selectable row holds no buttons or menu: its
 * actions live on what it opens. A disabled selectable row renders as a disabled button.
 */
type SelectableRow = {
  readOnly?: never
  actions?: never
}

type ActivityTarget =
  | ({
      /** A path navigates in place; an absolute URL opens in a new tab. */
      href: string
      onOpen?: never
      render?: never
    } & SelectableRow)
  | ({ href?: never; onOpen: () => void; render?: never } & SelectableRow)
  /** The row's own link element, for a destination whose navigation carries a guard. */
  | ({ href?: never; onOpen?: never; render: ReactElement<{ className?: string }> } & SelectableRow)
  /** A row that opens nothing: its actions are visible buttons on the right. */
  | {
      href?: never
      onOpen?: never
      render?: never
      readOnly: true
      actions?: ReactNode
    }

type ActivityRowProps = ActivityRowBaseProps & ActivityTarget

const ROW_CLASS = `flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent p-2 text-left text-[var(--text-primary)] text-sm no-underline ${focusRingClass} disabled:cursor-not-allowed`

function isAbsoluteHref(href: string) {
  return /^https?:\/\//i.test(href)
}

/**
 * The activity row: a 16px mark on the title's line, the title over its muted detail 2px apart,
 * and trailing text or buttons centered against both lines. Rendered as a list item, so it sits
 * inside a {@link Section}.
 */
export function ActivityRow({
  leading,
  title,
  detail,
  wrapDetail = false,
  textMetadata,
  disabled = false,
  density = 'regular',
  href,
  onOpen,
  render,
  readOnly,
  actions,
}: ActivityRowProps) {
  const interactive = !readOnly && !disabled
  const content = (
    <>
      <span
        className={cn(
          'flex min-w-0 flex-1 items-start gap-2',
          (textMetadata != null || actions != null) && 'pr-2',
          readOnly && 'basis-60'
        )}
      >
        {leading != null && (
          <span className='flex h-5 min-w-4 shrink-0 items-center justify-center text-[var(--text-icon)] [&>img]:size-4 [&>svg]:size-4'>
            {leading}
          </span>
        )}
        <span className='grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5'>
          <OverflowText
            label={title}
            className={cn(
              'text-sm',
              disabled ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
            )}
            focusTarget={interactive ? 'nearest-interactive' : undefined}
          />
          {detail != null &&
            (typeof detail === 'string' && !wrapDetail ? (
              <OverflowText
                label={detail}
                className='text-caption leading-[18px] text-[var(--text-muted)]'
              />
            ) : (
              <span className='min-w-0 text-caption leading-[18px] text-[var(--text-muted)]'>
                {detail}
              </span>
            ))}
        </span>
      </span>
      {textMetadata != null && (
        <span className='inline-flex max-w-[45%] shrink-0 items-center gap-2 text-caption leading-[18px] [overflow-wrap:anywhere] text-[var(--text-muted)]'>
          {textMetadata}
        </span>
      )}
      {readOnly && actions != null && (
        <span className='ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2'>
          {actions}
        </span>
      )}
    </>
  )
  const rowClass = cn(
    ROW_CLASS,
    density === 'comfortable' && 'min-h-14',
    readOnly && 'cursor-default flex-wrap'
  )

  return (
    <li
      className={cn(
        'flex min-w-0 list-none rounded-md transition-colors',
        interactive && 'hover-hover:bg-[var(--surface-hover)]'
      )}
    >
      {readOnly ? (
        <div className={rowClass} aria-disabled={disabled || undefined}>
          {content}
        </div>
      ) : render && !disabled ? (
        cloneElement(render, { className: cn(rowClass, render.props.className) }, content)
      ) : href !== undefined && !disabled && isAbsoluteHref(href) ? (
        <a href={href} target='_blank' rel='noopener noreferrer' className={rowClass}>
          {content}
        </a>
      ) : href !== undefined && !disabled ? (
        <Link href={href} className={rowClass}>
          {content}
        </Link>
      ) : (
        <button type='button' className={rowClass} onClick={onOpen} disabled={disabled}>
          {content}
        </button>
      )}
    </li>
  )
}
