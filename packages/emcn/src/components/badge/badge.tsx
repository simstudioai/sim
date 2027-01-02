import type {
  ComponentProps,
  ComponentType,
  CSSProperties,
  MouseEventHandler,
  ReactNode,
} from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/cn'
import { chipFilledFillTokens, focusRingOutsetClass } from '../chip/chrome'

/**
 * The platform's one inline label: a borderless tag, 22px for a status (a 5px round
 * dot when it takes one) and 20px for content.
 *
 * @remarks
 * Two families share the component:
 * - **Status labels** (`gray`, the default, and the colours `green`, `red`, `blue`,
 *   `purple`, `orange`, `amber`): caption text on a
 *   soft tint of their ink. Only these take a `dot`. `gray` is the neutral label for
 *   metadata, roles, types and states such as "Default" or "Disabled".
 * - **Content tags** (`mono`, `field`, `workflow`, `brand`): body-size text that sits in
 *   line with prose or inside a field. `mono` is a value in body ink; `field` is
 *   `mono` stepped one level away from the form-field surface so it stays legible on an
 *   input. `workflow` pairs with `tone` for the workflow renderer's fixed type cues
 *   ({@link WORKFLOW_TONE_STYLES}). `brand` paints a provider colour supplied through
 *   `brandColor`, with `brandForeground` choosing the label ink.
 */
const badgeVariants = cva(
  'inline-flex min-h-5.5 items-center gap-1.5 rounded-md px-1.75 text-caption leading-4.5 transition-colors forced-colors:outline-1 forced-colors:-outline-offset-1 forced-colors:outline-solid',
  {
    variants: {
      variant: {
        gray: 'bg-[var(--badge-gray-bg)] text-[var(--badge-gray-text)]',
        green: 'bg-[var(--badge-success-bg)] text-[var(--badge-success-text)]',
        red: 'bg-[var(--badge-error-bg)] text-[var(--badge-error-text)]',
        blue: 'bg-[var(--badge-blue-bg)] text-[var(--badge-blue-text)]',
        purple: 'bg-[var(--badge-purple-bg)] text-[var(--badge-purple-text)]',
        orange: 'bg-[var(--badge-orange-bg)] text-[var(--badge-orange-text)]',
        amber: 'bg-[var(--badge-amber-bg)] text-[var(--badge-amber-text)]',
        mono: `${chipFilledFillTokens} text-[var(--text-primary)]`,
        field: 'bg-[var(--surface-field-tag)] text-[var(--text-primary)]',
        workflow: '',
        brand: '',
      },
      brandForeground: {
        light: '',
        dark: '',
      },
      invalid: {
        true: '',
      },
    },
    compoundVariants: [
      {
        variant: ['mono', 'field', 'workflow', 'brand'],
        className: 'min-h-5 gap-0.75 px-1 text-sm leading-5',
      },
      {
        variant: 'field',
        invalid: true,
        className: 'bg-[var(--badge-error-bg)] text-[var(--badge-error-text)]',
      },
      { variant: 'brand', brandForeground: 'light', className: 'text-white' },
      { variant: 'brand', brandForeground: 'dark', className: 'text-black' },
    ],
    defaultVariants: {
      variant: 'gray',
      brandForeground: 'light',
    },
  }
)

/**
 * The `workflow` variant's fills: the workflow renderer's type cues, one value in both themes.
 * They are literal colours, not tokens, because the renderer also draws in the docs site, which
 * loads none of the app's tokens, so like a `brand` fill they are data applied through `style`.
 * `inverse` is the one exception: its near-black fill vanishes on the dark canvas, so it reads
 * `--workflow-tone-inverse` (lifted in the dark canvas palette) and falls back to the literal
 * where no token is loaded. `neutral` is the only outlined tone: an inset ring, not a border,
 * keeps it the size of every filled sibling.
 */
const WORKFLOW_TONE_STYLES = {
  neutral: { background: '#FFFFFF', color: '#1A1A1A', boxShadow: 'inset 0 0 0 1px #C3C3C3' },
  inverse: { background: 'var(--workflow-tone-inverse, #3B3B3B)', color: '#F8F8F8' },
  ash: { background: '#E6E6E6', color: '#1A1A1A' },
  orange: { background: '#FF4C00', color: '#F8F8F8' },
  blue: { background: '#0062FF', color: '#F8F8F8' },
  green: { background: '#188F00', color: '#F8F8F8' },
  yellow: { background: '#FFEF08', color: '#1A1A1A' },
  purple: { background: '#AA00FF', color: '#F8F8F8' },
  identity: { background: '#8B5CF6', color: '#F8F8F8' },
  content: { background: '#007E80', color: '#FFFFFF' },
} satisfies Record<string, CSSProperties>

type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>['variant']>

/** Content tags draw their icons in the icon ink; every other variant's icons take the label colour. */
const ICON_INK_VARIANTS: ReadonlySet<BadgeVariant> = new Set(['mono', 'field'])

/** Variants that take a status `dot`. */
const DOT_VARIANTS: ReadonlySet<BadgeVariant> = new Set([
  'gray',
  'green',
  'red',
  'blue',
  'purple',
  'orange',
  'amber',
])

type BadgeIcon = ComponentType<{ className?: string }>

interface BadgeProps
  extends Omit<ComponentProps<'span'>, 'children'>, VariantProps<typeof badgeVariants> {
  children?: ReactNode
  /** A status dot before the label. Status labels only. */
  dot?: boolean
  /** Icon rendered before the label. */
  leftIcon?: BadgeIcon
  /** Icon rendered after the label; a button when `onRightIconClick` is set (e.g. remove). */
  rightIcon?: BadgeIcon
  /** Makes `rightIcon` a button. */
  onRightIconClick?: MouseEventHandler<HTMLButtonElement>
  /** Accessible label for the right-icon button; defaults to "Remove". */
  rightIconLabel?: string
  /** The `workflow` variant's type cue; `neutral` when unset. */
  tone?: keyof typeof WORKFLOW_TONE_STYLES
  /** Provider fill for the `brand` variant. */
  brandColor?: CSSProperties['background']
  /** Paints a `field` tag in the error tint, at the field geometry, for a value that failed validation. */
  invalid?: boolean
}

/**
 * @example <Badge variant='green' dot>Active</Badge>
 * @example <Badge>Default</Badge>
 * @example
 * <Badge variant='field' rightIcon={X} rightIconLabel={`Remove ${name}`} onRightIconClick={remove}>
 *   {name}
 * </Badge>
 */
function Badge({
  className,
  variant,
  tone,
  brandForeground,
  brandColor,
  invalid = false,
  dot = false,
  leftIcon: LeftIcon,
  rightIcon: RightIcon,
  onRightIconClick,
  rightIconLabel,
  style,
  children,
  ...props
}: BadgeProps) {
  const resolvedVariant = variant ?? 'gray'
  const iconClass = cn(
    'size-3.5 shrink-0',
    ICON_INK_VARIANTS.has(resolvedVariant) && !invalid && 'text-[var(--text-icon)]'
  )
  const resolvedStyle =
    resolvedVariant === 'brand'
      ? { ...style, background: brandColor }
      : resolvedVariant === 'workflow'
        ? { ...WORKFLOW_TONE_STYLES[tone ?? 'neutral'], ...style }
        : style

  return (
    <span
      className={cn(badgeVariants({ variant, brandForeground, invalid }), className)}
      style={resolvedStyle}
      {...props}
    >
      {dot && DOT_VARIANTS.has(resolvedVariant) && (
        <span className='size-1.25 shrink-0 rounded-full bg-current forced-colors:bg-[CanvasText]' />
      )}
      {LeftIcon && <LeftIcon className={iconClass} />}
      {children}
      {RightIcon &&
        (onRightIconClick ? (
          <button
            type='button'
            onClick={onRightIconClick}
            aria-label={rightIconLabel ?? 'Remove'}
            className={cn(
              'relative flex shrink-0 items-center rounded-xs opacity-80 transition-opacity before:absolute before:-inset-2 before:content-[""] hover-hover:opacity-100',
              focusRingOutsetClass
            )}
          >
            <RightIcon className={iconClass} />
          </button>
        ) : (
          <RightIcon className={iconClass} />
        ))}
    </span>
  )
}

export { Badge, badgeVariants }
