'use client'

import {
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ComponentType,
  type ForwardedRef,
  forwardRef,
  isValidElement,
  type ReactNode,
  useCallback,
  useRef,
  useState,
} from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import Link, { type LinkProps } from 'next/link'
import { cn } from '../../lib/cn'
import { assignRef } from '../../lib/ref'
import { blockDisabledControl } from '../button/button'
import {
  MobileTouchTarget,
  mobileTouchTargetClass,
  touchHitAreaClass,
} from '../mobile-touch-target/mobile-touch-target'
import { OverflowText, overflowTextClipClass } from '../overflow-text/overflow-text'
import { useControlTooltip } from '../tooltip/tooltip'
import { DisclosureChevron } from './chevron'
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
  controlTransitionClass,
  destructiveHoverClass,
  focusRingClass,
  focusRingOnFillClass,
  forcedColorsEdgeClass,
  pressScaleClass,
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
 * A glyph beside a label (`leftIcon`, `rightIcon`) takes 2px less padding on its side than text does,
 * because a glyph's box carries its own side bearing: 6px instead of 8 on the chip, 8px instead of 10
 * on `md`, 4px instead of 6 on `sm`. `Chip` and `ChipLink` set it themselves; a raw `chipVariants`
 * button passes `leading`/`trailing` when its content starts or ends with a glyph beside a label.
 * A `fullWidth` row, a sidebar row and a filled field trigger keep their padding, so their icons
 * stay in the list's column.
 *
 * `edge='start'` aligns a bare chip's first mark (its icon, else its label) with the content edge it
 * sits on: it pulls the chip out by exactly its own start padding, so an action under a list or menu
 * lines up with the content above it while its hover pill still extends past it. `edge='end'` is its
 * mirror for a chip that ends a row, such as a section header's action: its last mark sits on the
 * rows' end edge. An `iconOnly` chip moves by its glyph's inset instead (7px, 8px on `md`, 5px on
 * `sm`). It is optical alignment, not spacing.
 *
 * A {@link DisclosureChevron} passed as `rightAdornment` counts as a trailing glyph.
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
  `group group/chip cursor-pointer ${chipGeometryUnroundedClass} ${focusRingClass} ${controlTransitionClass} disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40`,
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
      /**
       * A square, icon-only chip at the chip's height. Requires an `aria-label`, which it shows as its tooltip (as does any chip with no children).
       * On a touch phone a labelled chip grows to 44px; an icon-only one keeps its square, so its
       * `edge` offset still lands its glyph on the line, and reaches 44px through an invisible hit area.
       */
      iconOnly: {
        true: `justify-center gap-0 px-0 ${touchHitAreaClass}`,
        false: 'max-md:pointer-coarse:min-h-11 max-md:pointer-coarse:min-w-11',
      },
      edge: { none: '', start: '', end: '' },
      /** A glyph comes before the label: the start padding drops 2px. */
      leading: { true: '', false: '' },
      /** A glyph comes after the label: the end padding drops 2px. */
      trailing: { true: '', false: '' },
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
      { leading: true, size: 'default', className: 'pl-1.5' },
      { leading: true, size: 'md', className: 'pl-2' },
      { leading: true, size: 'sm', className: 'pl-1' },
      { trailing: true, size: 'default', className: 'pr-1.5' },
      { trailing: true, size: 'md', className: 'pr-2' },
      { trailing: true, size: 'sm', className: 'pr-1' },
      { iconOnly: false, leading: false, size: 'default', edge: 'start', className: '-ml-2' },
      { iconOnly: false, leading: false, size: 'md', edge: 'start', className: '-ml-2.5' },
      { iconOnly: false, leading: false, size: 'sm', edge: 'start', className: '-ml-1.5' },
      { iconOnly: false, leading: true, size: 'default', edge: 'start', className: '-ml-1.5' },
      { iconOnly: false, leading: true, size: 'md', edge: 'start', className: '-ml-2' },
      { iconOnly: false, leading: true, size: 'sm', edge: 'start', className: '-ml-1' },
      { iconOnly: false, trailing: false, size: 'default', edge: 'end', className: '-mr-2' },
      { iconOnly: false, trailing: false, size: 'md', edge: 'end', className: '-mr-2.5' },
      { iconOnly: false, trailing: false, size: 'sm', edge: 'end', className: '-mr-1.5' },
      { iconOnly: false, trailing: true, size: 'default', edge: 'end', className: '-mr-1.5' },
      { iconOnly: false, trailing: true, size: 'md', edge: 'end', className: '-mr-2' },
      { iconOnly: false, trailing: true, size: 'sm', edge: 'end', className: '-mr-1' },
      { iconOnly: true, size: 'default', edge: 'start', className: '-ml-1.75' },
      { iconOnly: true, size: 'md', edge: 'start', className: '-ml-2' },
      { iconOnly: true, size: 'sm', edge: 'start', className: '-ml-1.25' },
      { iconOnly: true, size: 'default', edge: 'end', className: '-mr-1.75' },
      { iconOnly: true, size: 'md', edge: 'end', className: '-mr-2' },
      { iconOnly: true, size: 'sm', edge: 'end', className: '-mr-1.25' },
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
      /** A chip with its own shape sinks when pressed; a bare chip or a full-width row only tints. */
      {
        variant: ['primary', 'destructive', 'border-shadow'],
        fullWidth: false,
        className: pressScaleClass,
      },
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
      leading: false,
      trailing: false,
      destructiveHover: false,
    },
  }
)

type ChipIcon = ComponentType<{ className?: string }>

/** The label `ChipContent` renders: an `OverflowText` for text, else a span it marks. */
const CHIP_LABEL_SELECTOR = ':scope > [data-overflow-text], :scope > [data-chip-label]'

/**
 * Whether a `mobileIconOnly` chip is showing its icon face. The collapse is a CSS media or container
 * query, so this reads its result: one `ResizeObserver` on the chip reports collapsed while the label
 * renders at the `sr-only` 1px. False on the server, before the first measure and when `enabled` is off.
 */
function useCollapsedLabel<E extends HTMLElement>(enabled: boolean, forwardedRef: ForwardedRef<E>) {
  const [collapsed, setCollapsed] = useState(false)
  const observer = useRef<ResizeObserver | null>(null)
  const ref = useCallback(
    (node: E | null) => {
      assignRef(forwardedRef, node)
      observer.current?.disconnect()
      observer.current = null
      if (!node) return
      if (!enabled || typeof ResizeObserver === 'undefined') {
        setCollapsed(false)
        return
      }
      observer.current = new ResizeObserver(() => {
        const label = node.querySelector(CHIP_LABEL_SELECTOR)
        setCollapsed(label != null && label.getBoundingClientRect().width <= 1)
      })
      observer.current.observe(node)
    },
    [enabled, forwardedRef]
  )
  return { ref, collapsed }
}

/** Whether a chip renders a label next to its icons. */
function hasLabel(children: ReactNode) {
  return children != null && children !== false
}

/** A chip's plain-text label: its string or number children, else none. */
function chipTextLabel(children: ReactNode) {
  return typeof children === 'string' || typeof children === 'number' ? String(children) : undefined
}

/**
 * The name a chip's icon face shows as its tooltip: the `aria-label` of an icon-only or label-less
 * chip, and the hidden label (or `aria-label`) of a collapsed `mobileIconOnly` chip. A chip whose
 * label is visible gets none, so the tooltip never repeats it.
 */
function iconFaceTooltip(
  iconOnly: boolean | null | undefined,
  collapsed: boolean,
  ariaLabel: string | undefined,
  children: ReactNode
): string | undefined {
  if (iconOnly || !hasLabel(children)) return ariaLabel
  return collapsed ? (ariaLabel ?? chipTextLabel(children)) : undefined
}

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

interface ChipBaseProps extends Omit<
  VariantProps<typeof chipVariants>,
  'variant' | 'leading' | 'trailing'
> {
  variant?: ChipVariant
  /** Icon component rendered before the label. */
  leftIcon?: ChipIcon
  /** Custom content rendered before the label. Takes precedence over `leftIcon`. */
  leftAdornment?: ReactNode
  /** Icon component rendered after the label. */
  rightIcon?: ChipIcon
  /** Custom content rendered after the label, such as a spinning loader. Takes precedence over `rightIcon`. */
  rightAdornment?: ReactNode
  /** Below the desktop breakpoint, or inside a `@container/toolbar` under 32rem, show a 30px icon face (a reserved 44px hit target on mobile). Requires a glyph and a visible or accessible label, which the icon face shows as its tooltip. */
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
  labelCollapsed,
  children,
}: ChipBaseProps & {
  /** The label is hidden behind the icon face, whose own tooltip names the chip instead. */
  labelCollapsed: boolean
}) {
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
  const textLabel = chipTextLabel(children)
  return (
    <>
      {leftAdornment ?? (LeftIcon ? <LeftIcon className={iconClass} /> : null)}
      {textLabel != null ? (
        <OverflowText
          label={textLabel}
          className={labelClass}
          focusTarget='nearest-interactive'
          tooltipEnabled={!labelCollapsed}
        />
      ) : hasLabel(children) ? (
        <span data-chip-label='' className={cn(overflowTextClipClass, labelClass)}>
          {children}
        </span>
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
    (hasLabel(children) || labelled)
  )
  const resolvedSize = resolveChipSize(variant, size)
  const glyphBesideLabel = !iconOnly && !fullWidth && hasLabel(children)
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
        leading: glyphBesideLabel && leftIcon != null,
        trailing:
          glyphBesideLabel &&
          (rightIcon != null ||
            (isValidElement(rightAdornment) && rightAdornment.type === DisclosureChevron)),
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
  const label = useCollapsedLabel(chrome.compactOnMobile && hasLabel(children), ref)
  const { triggerProps, tooltip } = useControlTooltip(
    blocked
      ? disabledReason
      : iconFaceTooltip(iconOnly, label.collapsed, props['aria-label'], children),
    blocked,
    own
  )
  return (
    <MobileTouchTarget {...chrome.touchTarget}>
      <button
        ref={label.ref}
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
          labelCollapsed={label.collapsed}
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
  const label = useCollapsedLabel(chrome.compactOnMobile && hasLabel(children), ref)
  const { triggerProps, tooltip } = useControlTooltip(
    iconFaceTooltip(iconOnly, label.collapsed, props['aria-label'], children),
    false,
    props
  )
  return (
    <MobileTouchTarget {...chrome.touchTarget}>
      <Link ref={label.ref} className={chrome.className} {...props} {...triggerProps}>
        <ChipContent
          variant={variant}
          size={chrome.resolvedSize}
          destructiveHover={destructiveHover}
          leftIcon={leftIcon}
          leftAdornment={leftAdornment}
          rightIcon={rightIcon}
          rightAdornment={rightAdornment}
          mobileIconOnly={chrome.compactOnMobile}
          labelCollapsed={label.collapsed}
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
