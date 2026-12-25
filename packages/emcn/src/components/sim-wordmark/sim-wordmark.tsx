import { WORDMARK_PATHS, WORDMARK_VIEW_BOX } from './paths'

const WORDMARK_FILLS = {
  body: 'var(--text-body)',
  'brand-muted': 'var(--text-tertiary)',
} as const

const WORDMARK_SIZES = {
  nav: { width: 37, height: 18, className: '-translate-y-[1.5px] h-[18px] w-auto' },
  loading: { width: 67, height: 32, className: 'h-8 w-auto' },
} as const

export interface SimWordmarkProps {
  /** Navbar, or the centered application loading mark. */
  size?: keyof typeof WORDMARK_SIZES
  /** Body ink, or the muted brand ink. */
  tone?: keyof typeof WORDMARK_FILLS
}

/** Canonical Sim logotype, shared by browser and bundled desktop pages. */
export function SimWordmark({ size = 'nav', tone = 'body' }: SimWordmarkProps) {
  const { width, height, className } = WORDMARK_SIZES[size]
  const fill = WORDMARK_FILLS[tone]

  return (
    <svg
      viewBox={`0 0 ${WORDMARK_VIEW_BOX.width} ${WORDMARK_VIEW_BOX.height}`}
      width={width}
      height={height}
      fill='none'
      aria-hidden='true'
      className={className}
    >
      <g fill={fill}>
        {WORDMARK_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  )
}
