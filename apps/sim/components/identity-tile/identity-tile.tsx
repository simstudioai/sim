import { cn } from '@sim/emcn'

interface IdentityTileProps {
  /** Letter shown when there is no uploaded mark. */
  initial: string
  logoUrl?: string | null
  /** Accessible name for an uploaded mark; empty when the name is already beside it. */
  alt?: string
  /** Layout-only extras (visibility, positioning). Never chrome. */
  className?: string
  /** `data-slot` hook for tests and styling. */
  slot?: string
  /** `sm` is the 16px rail mark; `lg` is the 36px tile a row or card leads with. */
  size?: 'sm' | 'lg'
}

const SIZE_CLASS = {
  sm: 'size-4 rounded-md text-caption',
  lg: 'size-9 rounded-lg text-sm',
} as const

/**
 * The 16px mark for a workspace or organization: its uploaded logo, or its
 * initial on a neutral tile. There is no per-entity color — every tile is the
 * same gray so an uploaded mark is the only thing that distinguishes one from
 * another, exactly as an icon would.
 *
 * Chrome matches the chip family: the control radius and the small type token
 * in body ink. The fill is `--surface-6`, one step past the chip hover fill, so
 * the tile still reads as a tile on a hovered row instead of dissolving into
 * it. Plain `img`/`div`
 * rather than the emcn `Avatar`, whose Radix root renders a `<span>` — and globals
 * fade every `span` in the collapsed rail to `opacity: 0`, which would blank the
 * mark exactly where it is the only thing left to see.
 */
export function IdentityTile({
  initial,
  logoUrl,
  alt = '',
  className,
  slot,
  size = 'sm',
}: IdentityTileProps) {
  if (logoUrl) {
    return (
      <img
        data-slot={slot}
        src={logoUrl}
        alt={alt}
        referrerPolicy='no-referrer'
        className={cn('shrink-0 object-cover', SIZE_CLASS[size], className)}
      />
    )
  }
  return (
    <div
      data-slot={slot}
      aria-hidden='true'
      className={cn(
        'flex shrink-0 items-center justify-center bg-[var(--surface-6)] leading-none text-[var(--text-primary)]',
        SIZE_CLASS[size],
        className
      )}
    >
      {initial}
    </div>
  )
}
