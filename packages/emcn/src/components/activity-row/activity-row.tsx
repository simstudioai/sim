'use client'

import { cloneElement, type ReactElement, type ReactNode, useId } from 'react'
import Link from 'next/link'
import { cn } from '../../lib/cn'
import { focusRingClass } from '../chip/chrome'
import { OverflowText } from '../overflow-text/overflow-text'

interface ActivityRowBaseProps {
  /** The mark centered on the title's line: an icon or a logo, a bare 16px mark at every density. */
  leading?: ReactNode
  /** A string fades when clipped; a node renders as given, on one line. */
  title: ReactNode
  /** The muted second line. A string fades when clipped; a node renders as given. */
  detail?: ReactNode
  /** Muted text (or a status tag) on the right, centered against both lines. */
  textMetadata?: ReactNode
  /** Unavailable: the title takes muted ink and a selectable row stops being a target. */
  disabled?: boolean
  /**
   * `comfortable` (the default) for a list of resources (a settings list, a gallery of
   * sources): a 56px row, its title 13/18 regular over a 12/18 detail. `regular` for lines of
   * activity: a 13/18 medium title over a 12/16 detail. `compact` is the resource row on one 40px
   * line, for a dense list of toggles.
   * @default 'comfortable'
   */
  density?: 'regular' | 'comfortable' | 'compact'
  /**
   * A row that is not one of a list (a detail's heading, a record's summary above its notes):
   * rendered outside a list item and without the row's padding, so its text sits on the
   * column's edge like the content around it.
   */
  flush?: boolean
  /**
   * A selectable row's accessible name when its title alone does not say what opening it does
   * (`Connect Okta`, `Use template …`); the detail line then describes it.
   */
  'aria-label'?: string
}

/**
 * A row is selectable (it opens something and lights up on hover) or read-only. A read-only row
 * holds buttons on its right, friendliest last. A selectable row may hold one trailing ⋯ (or a
 * single quiet button) for what opening it does not cover; it sits beside the row's target, never
 * inside it. A disabled selectable row renders as a disabled button.
 */
type SelectableRow = {
  readOnly?: never
  /** A trailing ⋯ (`RowActionsMenu`) beside the row's target, for actions opening it does not cover. */
  actions?: ReactNode
  keepActionsInline?: never
}

type ActivityTarget =
  | ({
      /** A path navigates in place; an absolute URL opens in a new tab. */
      href: string
      onOpen?: never
      render?: never
    } & SelectableRow)
  | ({ href?: never; onOpen: () => void; render?: never } & SelectableRow)
  /** The row's own link element (a Next `Link` with its own props, such as `prefetch={false}`); the row clones its class and content into it. */
  | ({ href?: never; onOpen?: never; render: ReactElement<{ className?: string }> } & SelectableRow)
  /** A row that opens nothing: its actions are visible buttons on the right. */
  | {
      href?: never
      onOpen?: never
      render?: never
      readOnly: true
      actions?: ReactNode
      /**
       * Keeps the actions on the title's line at any width, the title fading to make room: for a
       * row in a fixed-width surface such as a menu. Otherwise a narrow row wraps its actions below.
       */
      keepActionsInline?: boolean
    }

type ActivityRowProps = ActivityRowBaseProps & ActivityTarget

const ROW_CLASS = `flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent text-left text-[var(--text-primary)] text-control no-underline ${focusRingClass} disabled:cursor-not-allowed`

/**
 * A bare list of rows outside a {@link Section}: it bleeds the rows' own 8px padding, so their
 * text lines up with the column while their hover fill reaches past it. The one sanctioned
 * bleed; never hand-roll `-mx-2`.
 */
export const activityListClass = 'm-0 -mx-2 flex min-w-0 list-none flex-col gap-0.5 p-0'

/** Whether `href` leaves the app (an absolute http(s) URL), so a link to it opens in a new tab. */
export function isAbsoluteHref(href: string) {
  return /^https?:\/\//i.test(href)
}

/**
 * The one list row: a mark on the title's line, the 13/18 title over its muted 12px detail, and
 * trailing text or buttons centered against both lines. Rendered as a list item, so it sits
 * inside a {@link Section}, a settings list or an {@link activityListClass} list.
 */
export function ActivityRow({
  leading,
  title,
  detail,
  textMetadata,
  disabled = false,
  density = 'comfortable',
  flush = false,
  'aria-label': ariaLabel,
  href,
  onOpen,
  render,
  readOnly,
  actions,
  keepActionsInline = false,
}: ActivityRowProps) {
  const interactive = !readOnly && !disabled
  const detailId = useId()
  const describedBy = ariaLabel && detail != null ? detailId : undefined
  const targetLabel = { 'aria-label': ariaLabel, 'aria-describedby': describedBy }
  const resource = density !== 'regular'
  const titleClass = cn(
    resource ? 'text-control' : 'text-control font-medium',
    disabled ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
  )
  const content = (
    <>
      <span
        className={cn(
          'flex min-w-0 flex-1 gap-2',
          detail == null ? 'items-center' : 'items-start',
          (textMetadata != null || actions != null) && 'pr-2',
          readOnly && !keepActionsInline && 'basis-40'
        )}
      >
        {leading != null && (
          <span
            className={cn(
              'flex min-w-4 shrink-0 items-center justify-center text-[var(--text-icon)] [&>img]:size-4 [&>svg]:size-4',
              resource ? 'h-4.5' : 'h-5'
            )}
          >
            {leading}
          </span>
        )}
        <span
          className={cn(
            'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)]',
            resource ? 'gap-0.5' : 'gap-1'
          )}
        >
          <OverflowText
            label={typeof title === 'string' ? title : ''}
            className={titleClass}
            focusTarget={interactive ? 'nearest-interactive' : undefined}
          >
            {typeof title === 'string' ? undefined : title}
          </OverflowText>
          {detail != null &&
            (typeof detail === 'string' ? (
              <span id={detailId} className='grid min-w-0'>
                <OverflowText
                  label={detail}
                  className={cn(
                    'text-caption text-[var(--text-muted)]',
                    resource ? 'leading-4.5' : 'leading-4'
                  )}
                />
              </span>
            ) : (
              <span
                id={detailId}
                className={cn(
                  'min-w-0 text-caption text-[var(--text-muted)]',
                  resource ? 'leading-4.5' : 'leading-4'
                )}
              >
                {detail}
              </span>
            ))}
        </span>
      </span>
      {textMetadata != null && (
        <span className='inline-flex max-w-[45%] shrink-0 items-center gap-2 text-caption leading-4.5 [overflow-wrap:anywhere] text-[var(--text-muted)]'>
          {textMetadata}
        </span>
      )}
      {readOnly && actions != null && (
        <span
          className={cn(
            'ml-auto flex shrink-0 items-center justify-end gap-2',
            !keepActionsInline && 'flex-wrap'
          )}
        >
          {actions}
        </span>
      )}
    </>
  )
  const rowClass = cn(
    ROW_CLASS,
    !flush && 'p-2',
    density === 'comfortable' && 'min-h-14',
    density === 'compact' && 'min-h-10 py-0 max-md:pointer-coarse:min-h-11',
    readOnly && 'cursor-default',
    readOnly && !keepActionsInline && 'flex-wrap'
  )

  const Item = flush ? 'div' : 'li'
  return (
    <Item
      className={cn(
        'flex min-w-0 list-none rounded-lg transition-colors',
        interactive && 'hover-hover:bg-[var(--surface-hover)]'
      )}
    >
      {readOnly ? (
        <div className={rowClass} aria-disabled={disabled || undefined}>
          {content}
        </div>
      ) : render && !disabled ? (
        cloneElement(
          render,
          { className: cn(rowClass, render.props.className), ...targetLabel },
          content
        )
      ) : href !== undefined && !disabled && isAbsoluteHref(href) ? (
        <a
          href={href}
          target='_blank'
          rel='noopener noreferrer'
          className={rowClass}
          {...targetLabel}
        >
          {content}
        </a>
      ) : href !== undefined && !disabled ? (
        <Link href={href} className={rowClass} {...targetLabel}>
          {content}
        </Link>
      ) : (
        <button
          type='button'
          className={rowClass}
          onClick={onOpen}
          disabled={disabled}
          {...targetLabel}
        >
          {content}
        </button>
      )}
      {!readOnly && actions != null && (
        <span className='flex shrink-0 items-center gap-2 pr-2'>{actions}</span>
      )}
    </Item>
  )
}
