import { type ReactNode, useId } from 'react'
import { cn, OverflowText } from '@sim/emcn'
import Link from 'next/link'

/**
 * The canonical settings "resource row": a 16px mark, a title + muted description
 * text block, and an optional trailing slot (action chips, a {@link RowActionsMenu},
 * a status label, etc.). A row that opens something is the whole-row target: no
 * trailing arrow.
 */
interface SettingsResourceRowBaseProps {
  /**
   * The 16px mark in `--text-icon`; a `<svg>` or `<img>` is normalized to 16px, so
   * callers pass their raw icon node. Never a tile. Omit it for rows whose resource
   * has no identity glyph (an API key, a permission group).
   */
  icon?: ReactNode
  /** Primary line — truncates. */
  title: ReactNode
  /** Secondary muted line — truncates. */
  description?: ReactNode
  /**
   * Interactive controls pinned to the row's end (chips, actions menu). These sit
   * ABOVE the row's own hit area, so their clicks are theirs. The row keeps them at
   * their natural size — callers never need their own `shrink-0`.
   *
   * Decorative trailing content (a status badge, a tag) belongs in {@link badge}:
   * anything placed here swallows clicks meant for the row.
   */
  trailing?: ReactNode
  /**
   * Decorative trailing content — a status badge or tag. Rendered before
   * {@link trailing} and made click-through, so it never turns the row's right
   * edge into a dead zone.
   */
  badge?: ReactNode
  /**
   * Drops the row's `-mx-2` bleed and padding. For a row that is not in a list —
   * a detail heading — or one inside a fixed-height `overflow-y-auto` box, where
   * the bleed would force a horizontal scrollbar.
   */
  flush?: boolean
  /** Compact single-line controls retain a 40px row without changing the default resource layout. */
  density?: 'default' | 'compact'
  /** Renders the row as unavailable without an activation target. */
  disabled?: boolean
}

/**
 * How the row activates: `href` renders a real link (prefer it over `onClick` + `router.push`),
 * `onClick` a button; either stretches its hit area under `trailing`, so never wrap the row in
 * a `<button>`. An activatable row names its control with `clickLabel`.
 */
type SettingsResourceRowActivation =
  | {
      clickLabel: string
      onClick?: () => void
      href?: string
    }
  | { clickLabel?: undefined; onClick?: undefined; href?: undefined }

type SettingsResourceRowProps = SettingsResourceRowBaseProps & SettingsResourceRowActivation

/**
 * Single-column list of {@link SettingsResourceRow}s. The rows carry their own
 * `-mx-2` bleed and padding, so the container only sets the rhythm.
 */
export const RESOURCE_LIST_STACK = 'flex flex-col gap-y-0.5'

/**
 * Responsive two-up card grid worn by the skills, integrations, and passwords
 * lists. The column gap budgets for the rows' own `-mx-2`: 24px of track gap
 * minus 16px of combined bleed leaves the same 8px gutter a stack row gets.
 * Narrowing it makes neighbouring rows — and their hit areas — overlap.
 *
 * The track minimum is 264px, not 280px, for the same reason: `auto-fit` measures
 * tracks rather than margin boxes, so the wider gap would otherwise drop to one
 * column 32px earlier than this grid did when the container owned the bleed.
 */
export const RESOURCE_LIST_GRID =
  'grid grid-cols-[repeat(auto-fit,minmax(264px,1fr))] gap-x-6 gap-y-0.5'

const ICON_CLASS =
  'flex size-4 shrink-0 items-center justify-center text-[var(--text-icon)] [&_svg]:size-4 [&_img]:size-4'

export function SettingsResourceRow({
  icon,
  title,
  description,
  trailing,
  badge,
  onClick,
  href,
  clickLabel,
  flush = false,
  density = 'default',
  disabled = false,
}: SettingsResourceRowProps) {
  const describedById = useId()
  const isActivatable = !disabled && Boolean(onClick || href)
  const cluster = (
    <>
      {icon != null && <div className={ICON_CLASS}>{icon}</div>}
      <div className='relative z-10 flex min-w-0 flex-col justify-center gap-0.5 text-left'>
        {typeof title === 'string' ? (
          <OverflowText
            label={title}
            className='text-sm text-[var(--text-primary)]'
            focusTarget={isActivatable ? 'nearest-interactive' : undefined}
          />
        ) : (
          <span className='truncate text-sm text-[var(--text-primary)]'>{title}</span>
        )}
        {description != null &&
          (typeof description === 'string' ? (
            <span id={describedById} className='min-w-0'>
              <OverflowText
                label={description}
                className='block text-caption leading-[18px] text-[var(--text-muted)]'
              />
            </span>
          ) : (
            <span
              id={describedById}
              className='truncate text-caption leading-[18px] text-[var(--text-muted)]'
            >
              {description}
            </span>
          ))}
      </div>
    </>
  )
  const clusterClass = 'flex min-w-0 items-center gap-2'
  const hasEnd = badge != null || trailing != null
  // Decoration stays click-through so the row's right edge never
  // becomes a dead zone; only `trailing` takes pointer events back.
  const end = hasEnd ? (
    <div className='pointer-events-none relative z-20 flex shrink-0 items-center gap-2'>
      {badge}
      {trailing != null && <div className='pointer-events-auto flex items-center'>{trailing}</div>}
    </div>
  ) : null

  // Row geometry is identical whether or not the row is activatable, so a list
  // mixing clickable and static rows keeps one height and one inset.
  const rowClass = cn(
    'flex items-center justify-between gap-2',
    !flush && '-mx-2 rounded-lg',
    !flush && (density === 'compact' ? 'px-2' : 'p-2'),
    density === 'compact' && 'min-h-10 max-md:pointer-coarse:min-h-11',
    disabled && 'cursor-not-allowed'
  )

  if (disabled || (!onClick && !href)) {
    return (
      <div className={rowClass}>
        <div className={clusterClass}>{cluster}</div>
        {end}
      </div>
    )
  }

  const controlClass = cn(
    clusterClass,
    'min-w-0 flex-1 cursor-pointer focus-visible:outline-hidden',
    'after:absolute after:inset-0 after:rounded-lg after:content-[""]',
    'focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--brand-blue)]'
  )

  return (
    <div
      className={cn(
        rowClass,
        'group relative transition-colors hover-hover:bg-[var(--surface-hover)]'
      )}
    >
      {href ? (
        <Link
          href={href}
          aria-label={clickLabel}
          aria-describedby={description != null ? describedById : undefined}
          className={controlClass}
        >
          {cluster}
        </Link>
      ) : (
        <button
          type='button'
          onClick={onClick}
          aria-label={clickLabel}
          aria-describedby={description != null ? describedById : undefined}
          className={controlClass}
        >
          {cluster}
        </button>
      )}
      {end}
    </div>
  )
}
