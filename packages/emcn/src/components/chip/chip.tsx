'use client'

import {
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ComponentType,
  forwardRef,
  type ReactNode,
} from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import Link, { type LinkProps } from 'next/link'
import { cn } from '../../lib/cn'
import { blockDisabledControl } from '../button/button'
import {
  MobileTouchTarget,
  mobileTouchTargetClass,
} from '../mobile-touch-target/mobile-touch-target'
import { OverflowText, overflowTextClipClass } from '../overflow-text/overflow-text'
import { useControlTooltip } from '../tooltip/tooltip'
import {
  chipActiveSurfaceClass,
  chipBorderShadowRing,
  chipContentIconClass,
  chipContentLabelClass,
  chipFieldFillTokens,
  chipGeometryUnroundedClass,
  chipHoverSurfaceClass,
  chipPrimaryFillTokens,
  chipRadiusClass,
  destructiveHoverClass,
  focusRingClass,
  focusRingOnFillClass,
  forcedColorsEdgeClass,
} from './chrome'

/**
 * The 30px chip, and the 32px button for its button-like variants — the platform's most common chrome pattern.
 *
 * Render targets:
 * - {@link Chip} → `<button>`
 * - {@link ChipLink} → Next.js `<Link>`
 * - `chipVariants({...})` → any other element (`<div role='button'>`, `<DropdownMenuTrigger asChild>` inner, etc.)
 *
 * @remarks
 * The implicit **default** variant is the bare pill — transparent, `--surface-hover` on hover, the shared `focusRingClass` on keyboard focus. Omit `variant`
 * to get it (shadcn-style); never write `variant='default'`. Named variants:
 * `filled` (the field fill, `--surface-2`, with `--surface-hover` layered over it on hover) — a borderless surface reserved for
 * chip FIELDS/TRIGGERS ({@link ChipInput}/{@link ChipDropdown}/{@link ChipDatePicker}), **never `Chip`
 * itself**; those triggers add the `--border-control` edge themselves via `TRIGGER_BORDER_CLASS`;
 * `primary` (`--surface-primary` fill), `destructive` (`--destructive-fill` under `--text-inverse`, AA in both themes), `border-shadow` (the one bordered button: the reading fill, the control edge and `shadow-subtle`).
 * `active` renders the default/filled chip in its selected state — `--surface-active` (layered over the filled fill), held through hover.
 * `fullWidth` swaps `inline-flex` for block-level `flex`, content at the start (a sidebar row). An action
 * spanning its container adds `className='justify-center'`: the label only grows to push a trailing icon to
 * the end, so without one it sits wherever the chip justifies it.
 * `shape` picks the corner radius: the implicit `default` is the `rounded-lg` pill; `round` is fully round
 * (`rounded-full`) for a chip sitting in a row of round controls. The radius lives in this variant rather than
 * in the base string so a raw `chipVariants({ shape: 'round' })` consumer emits exactly one radius.
 *
 * `edge='start'` aligns a bare text chip's label with the content edge it sits on: it pulls the chip
 * out by exactly its own inline padding, so a text action under a list or menu lines up with the content
 * above it while its hover pill still extends past them. It is optical alignment, not spacing, and is a no-op
 * on an `iconOnly` chip, which has no inline padding.
 *
 * The chip carries NO outer margin — spacing between chips belongs to the parent, as a `gap`, so a chip's visual
 * box is its layout box and a collapsing container can close fully.
 *
 * The default/filled hover lives in `active`-keyed compound variants (not the base variant string) so the
 * rest/hover classes are mutually exclusive — a chip renders AT MOST ONE `hover-hover:bg-*`. This keeps raw
 * `chipVariants({...})` consumers identical to `cn(chipVariants({...}))` ones; folding the non-active hover back
 * into the variant string would emit two conflicting hover classes that only `cn`'s tailwind-merge resolves,
 * silently diverging raw consumers (e.g. an active row that darkens with `Chip` but not with raw `chipVariants`).
 * The two surfaces themselves, and why an active chip takes no hover class at all, are documented on
 * {@link chipHoverSurfaceClass}.
 */
const chipVariants = cva(
  `group group/chip cursor-pointer ${chipGeometryUnroundedClass} ${focusRingClass} transition-colors disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 max-md:pointer-coarse:min-h-11 max-md:pointer-coarse:min-w-11`,
  {
    variants: {
      variant: {
        default: '',
        filled: chipFieldFillTokens,
        primary: `${chipPrimaryFillTokens} ${focusRingOnFillClass} hover-hover:bg-[var(--surface-primary-hover)] ${forcedColorsEdgeClass}`,
        destructive: `bg-[var(--destructive-fill)] text-[var(--text-inverse)] ${focusRingOnFillClass} hover-hover:brightness-106 ${forcedColorsEdgeClass}`,
        'border-shadow': `bg-[var(--surface-2)] ${chipBorderShadowRing} hover-hover:bg-[var(--surface-hover)]`,
      },
      shape: { default: '', round: 'rounded-full' },
      active: { true: '', false: '' },
      fullWidth: { true: 'flex w-full', false: 'inline-flex' },
      /**
       * `default` is the 30px chip (a row, a filter, a picker trigger, a quiet action);
       * `md` the 32px button (13px control type, 10px inline padding), which every
       * button-like variant (`primary`, `destructive`, `border-shadow`) takes unless a size
       * is passed; `sm` the 24px small control
       * (caption text, a 14px icon).
       */
      size: {
        default: '',
        md: 'h-8 gap-1.5 px-2.5 text-control',
        sm: 'h-6 px-1.5 text-caption',
      },
      /** A square, icon-only chip at the chip's height. Requires an `aria-label`, which it shows as its tooltip (as does any chip with no children). */
      iconOnly: { true: 'justify-center gap-0 px-0', false: '' },
      edge: { none: '', start: '' },
      /**
       * A destructive action that is not a dialog's confirm: quiet at rest, the error tint and ink on
       * hover. Applied last (below), so it wins over every variant's own hover.
       */
      destructiveHover: { true: '', false: '' },
    },
    compoundVariants: [
      { shape: 'default', size: ['default', 'md'], className: chipRadiusClass },
      /** The small control takes an item's 6px radius. */
      { shape: 'default', size: 'sm', className: 'rounded-md' },
      { iconOnly: true, size: 'default', className: 'w-[var(--chip-height,30px)]' },
      { iconOnly: true, size: 'md', className: 'w-8' },
      { iconOnly: true, size: 'sm', className: 'w-6' },
      { iconOnly: false, size: 'default', edge: 'start', className: '-ml-2' },
      { iconOnly: false, size: 'md', edge: 'start', className: '-ml-2.5' },
      { iconOnly: false, size: 'sm', edge: 'start', className: '-ml-1.5' },
      {
        variant: 'default',
        active: false,
        className: chipHoverSurfaceClass,
      },
      { variant: 'default', active: true, className: chipActiveSurfaceClass },
      /** The filled fill is opaque, so its hover and active tints layer over it instead of replacing it. */
      {
        variant: 'filled',
        active: false,
        className: 'hover-hover:tint-hover',
      },
      { variant: 'filled', active: true, className: 'tint-active' },
      { destructiveHover: true, className: destructiveHoverClass },
    ],
    defaultVariants: {
      variant: 'default',
      shape: 'default',
      active: false,
      fullWidth: false,
      size: 'default',
      iconOnly: false,
      edge: 'none',
      destructiveHover: false,
    },
  }
)

type ChipIcon = ComponentType<{ className?: string }>

/**
 * The icon face `mobileIconOnly` turns on below the desktop breakpoint, and also inside a narrow
 * toolbar: an ancestor marked `@container/toolbar` (the resource bar) that is under 32rem wide, such
 * as a list shown in the chat's resource panel.
 */
const CHIP_MOBILE_ICON_ONLY_CLASS =
  'max-md:size-7.5 max-md:justify-center max-md:gap-0 max-md:px-0 @max-lg/toolbar:size-7.5 @max-lg/toolbar:justify-center @max-lg/toolbar:gap-0 @max-lg/toolbar:px-0'

/**
 * Variants a `Chip`/`ChipLink` may render. The `default` (bare) chip is implicit
 * — omit `variant` to get it — and `filled` is excluded by design: it is reserved
 * for chip fields/triggers, never `Chip` itself. For a selected/toggle chip use
 * the `active` prop, not a variant.
 */
type ChipVariant = 'primary' | 'destructive' | 'border-shadow'

type ChipSize = NonNullable<VariantProps<typeof chipVariants>['size']>

/**
 * The size a chip renders at: the one passed, else the 32px button (`md`) for a
 * button-like variant and the 30px chip for the bare one.
 */
function resolveChipSize(variant: ChipVariant | undefined, size: ChipSize | null | undefined) {
  return size ?? (variant ? 'md' : 'default')
}

interface ChipBaseProps extends Omit<VariantProps<typeof chipVariants>, 'variant'> {
  variant?: ChipVariant
  /** Icon component rendered before the label. */
  leftIcon?: ChipIcon
  /** Custom content rendered before the label. Takes precedence over `leftIcon`. */
  leftAdornment?: ReactNode
  /** Icon component rendered after the label. */
  rightIcon?: ChipIcon
  /** Custom content rendered after the label, such as a spinning loader. Takes precedence over `rightIcon`. */
  rightAdornment?: ReactNode
  /** Below the desktop breakpoint, or inside a `@container/toolbar` under 32rem, show a 30px icon face (a reserved 44px hit target on mobile). Requires a glyph and a visible or accessible label. */
  mobileIconOnly?: boolean
  /** Keeps the 30px face and label on mobile while reserving a 44px touch target. */
  mobileCompact?: boolean
  children?: ReactNode
}

/**
 * `primary` and `destructive` set text color on the chip itself — their icon
 * and label inherit via `currentColor`. The default and `filled` chips need
 * explicit icon (`--text-icon`) and label (`--text-body`) colors.
 */
function ChipContent({
  variant,
  size,
  destructiveHover,
  leftIcon: LeftIcon,
  leftAdornment,
  rightIcon: RightIcon,
  rightAdornment,
  mobileIconOnly,
  children,
}: ChipBaseProps) {
  const hasTrailing = RightIcon != null || rightAdornment != null
  const isInverse = variant === 'primary' || variant === 'destructive'
  const hoverInk = destructiveHover && 'group-hover/chip:text-[var(--text-error)]'
  const iconClass = cn(
    chipContentIconClass,
    size === 'sm' && 'size-3.5',
    isInverse && 'text-current',
    hoverInk
  )
  const labelClass = cn(
    chipContentLabelClass,
    size === 'md' && 'text-control',
    size === 'sm' && 'text-caption',
    hasTrailing && 'flex-1',
    isInverse && 'text-current',
    hoverInk,
    mobileIconOnly && 'max-md:sr-only @max-lg/toolbar:sr-only'
  )
  const textLabel =
    typeof children === 'string' || typeof children === 'number' ? String(children) : null
  return (
    <>
      {leftAdornment ?? (LeftIcon ? <LeftIcon className={iconClass} /> : null)}
      {textLabel != null ? (
        <OverflowText label={textLabel} className={labelClass} focusTarget='nearest-interactive' />
      ) : children != null && children !== false ? (
        <span className={cn(overflowTextClipClass, labelClass)}>{children}</span>
      ) : null}
      {rightAdornment ?? (RightIcon ? <RightIcon className={iconClass} /> : null)}
    </>
  )
}

interface ChipChromeInput extends ChipBaseProps {
  className?: string
  /** Whether the chip carries an accessible name (`aria-label` / `aria-labelledby`). */
  labelled: boolean
}

/**
 * The class, size and mobile touch target `Chip` and `ChipLink` share: `mobileIconOnly` turns
 * compact only when there is a glyph to show and a label to hide.
 */
function resolveChipChrome({
  className,
  variant,
  shape,
  active,
  fullWidth,
  size,
  iconOnly,
  edge,
  destructiveHover,
  leftIcon,
  leftAdornment,
  rightIcon,
  rightAdornment,
  mobileIconOnly,
  mobileCompact,
  children,
  labelled,
}: ChipChromeInput) {
  const compactOnMobile = Boolean(
    mobileIconOnly &&
    (leftIcon || rightIcon || leftAdornment || rightAdornment) &&
    ((children != null && children !== false) || labelled)
  )
  const resolvedSize = resolveChipSize(variant, size)
  return {
    compactOnMobile,
    resolvedSize,
    touchTarget: {
      enabled: compactOnMobile || Boolean(mobileCompact),
      square: compactOnMobile,
      fullWidth: Boolean(fullWidth),
    },
    className: cn(
      chipVariants({
        variant,
        shape,
        active,
        fullWidth,
        size: resolvedSize,
        iconOnly,
        edge,
        destructiveHover,
      }),
      (compactOnMobile || mobileCompact) && mobileTouchTargetClass,
      compactOnMobile && CHIP_MOBILE_ICON_ONLY_CLASS,
      className
    ),
  }
}

interface ChipProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>, ChipBaseProps {
  /** Why a disabled chip is unavailable: it stays focusable and shows this as its tooltip. */
  disabledReason?: string
}

/**
 * @example <Chip leftIcon={Credit} onClick={openBilling}>{balance}</Chip>
 * @example <Chip leftIcon={Download} mobileIconOnly onClick={download}>Download</Chip>
 */
const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
  {
    className,
    variant,
    shape,
    active,
    fullWidth,
    size,
    iconOnly,
    edge,
    destructiveHover,
    leftIcon,
    leftAdornment,
    rightIcon,
    rightAdornment,
    mobileIconOnly,
    mobileCompact,
    disabledReason,
    children,
    type,
    ...props
  },
  ref
) {
  const blocked = Boolean(props.disabled && disabledReason)
  const own = blocked ? blockDisabledControl(props) : props
  const { triggerProps, tooltip } = useControlTooltip(
    blocked
      ? disabledReason
      : iconOnly || children == null || children === false
        ? props['aria-label']
        : undefined,
    blocked,
    own
  )
  const chrome = resolveChipChrome({
    className,
    variant,
    shape,
    active,
    fullWidth,
    size,
    iconOnly,
    edge,
    destructiveHover,
    leftIcon,
    leftAdornment,
    rightIcon,
    rightAdornment,
    mobileIconOnly,
    mobileCompact,
    children,
    labelled: Boolean(props['aria-label'] || props['aria-labelledby']),
  })
  return (
    <MobileTouchTarget {...chrome.touchTarget}>
      <button
        ref={ref}
        type={type ?? 'button'}
        className={chrome.className}
        {...own}
        {...triggerProps}
      >
        <ChipContent
          variant={variant}
          size={chrome.resolvedSize}
          destructiveHover={destructiveHover && !props.disabled}
          leftIcon={leftIcon}
          leftAdornment={leftAdornment}
          rightIcon={rightIcon}
          rightAdornment={rightAdornment}
          mobileIconOnly={chrome.compactOnMobile}
        >
          {children}
        </ChipContent>
        {tooltip}
      </button>
    </MobileTouchTarget>
  )
})

interface ChipLinkProps
  extends
    Omit<LinkProps, 'children'>,
    Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof LinkProps | 'children'>,
    ChipBaseProps {}

/**
 * A `Chip` that navigates. An `iconOnly` link shows its `aria-label` as its tooltip, like `Chip`.
 *
 * @example <ChipLink href='/integrations' active={isCurrent} leftIcon={ArrowLeft}>Integrations</ChipLink>
 */
const ChipLink = forwardRef<HTMLAnchorElement, ChipLinkProps>(function ChipLink(
  {
    className,
    variant,
    shape,
    active,
    fullWidth,
    size,
    iconOnly,
    edge,
    destructiveHover,
    leftIcon,
    leftAdornment,
    rightIcon,
    rightAdornment,
    mobileIconOnly,
    mobileCompact,
    children,
    ...props
  },
  ref
) {
  const { triggerProps, tooltip } = useControlTooltip(
    iconOnly || children == null || children === false ? props['aria-label'] : undefined,
    false,
    props
  )
  const chrome = resolveChipChrome({
    className,
    variant,
    shape,
    active,
    fullWidth,
    size,
    iconOnly,
    edge,
    destructiveHover,
    leftIcon,
    leftAdornment,
    rightIcon,
    rightAdornment,
    mobileIconOnly,
    mobileCompact,
    children,
    labelled: Boolean(props['aria-label'] || props['aria-labelledby']),
  })
  return (
    <MobileTouchTarget {...chrome.touchTarget}>
      <Link ref={ref} className={chrome.className} {...props} {...triggerProps}>
        <ChipContent
          variant={variant}
          size={chrome.resolvedSize}
          destructiveHover={destructiveHover}
          leftIcon={leftIcon}
          leftAdornment={leftAdornment}
          rightIcon={rightIcon}
          rightAdornment={rightAdornment}
          mobileIconOnly={chrome.compactOnMobile}
        >
          {children}
        </ChipContent>
        {tooltip}
      </Link>
    </MobileTouchTarget>
  )
})

/**
 * The control edge applied to `filled` and default chip triggers to read as
 * interactive form controls rather than static pills. Omitted on `primary`,
 * `destructive`, and `border-shadow` variants which carry their own surface
 * treatment.
 */
export const TRIGGER_BORDER_CLASS = 'border border-[var(--border-control)]'

export { Chip, ChipLink, chipVariants }
export type { ChipProps }
