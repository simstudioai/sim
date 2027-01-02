import { type ButtonHTMLAttributes, forwardRef, type MouseEvent } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/cn'
import {
  controlTransitionClass,
  destructiveHoverClass,
  focusRingClass,
  forcedColorsSelectedClass,
  pressScaleClass,
} from '../chip/chrome'
import {
  MobileTouchTarget,
  mobileTouchTargetClass,
  touchHitAreaClass,
} from '../mobile-touch-target/mobile-touch-target'
import { useControlTooltip } from '../tooltip/tooltip'

/**
 * Text buttons are the platform's 32px button (`md`, the default: 13px control
 * type, 10px inline padding, the control's 8px radius) or its 24px small step
 * (`sm`). Icon-only buttons are round, like the platform's icon buttons:
 * `size='icon'` is the 28px one (toolbars, headers, a dialog's close) and
 * `size='icon-sm'` the 24px compact one (a field's trailing affordance, a toast
 * dismiss, a section-header action). Both drop the text padding and never shrink.
 * The glyph is sized at the call site. On a touch phone an icon-only button keeps its visible
 * size and reaches 44px through an invisible hit area (`touchHitAreaClass`), so a call site never
 * sizes it up for touch.
 *
 * Glyphs also draw one step thinner than the 1.55 the icon set ships, so a lone
 * icon reads as a secondary affordance rather than a piece of UI text.
 *
 * An icon-only button (an icon size or `iconPadding`) shows its `aria-label` as a tooltip on
 * hover and keyboard focus, unless a caller's `Tooltip` already wraps it. `disabledReason`
 * keeps a disabled button focusable (`aria-disabled`) and shows the reason as its tooltip.
 * Buttons default to `type='button'`; pass `type='submit'` to submit a form.
 *
 * `edge` pulls a borderless button out by its own inset, so its label or glyph sits on the content
 * edge the row shares with the text above or below while the hover fill reaches past it: `start`
 * for a button that leads a row, `end` for one that ends it. A text size moves by its inline
 * padding; `icon` by 6px and `icon-sm` by 5px, the inset of the 16px and 14px glyph each is drawn
 * with; `iconPadding` by that padding.
 *
 * Compose them with `quiet` (the usual choice) or `ghost` (where the surrounding
 * surface owns the hover) — those pairings also pick up the muted icon color.
 * `quiet` hovers with `--surface-hover`, the same fill as a bare `Chip`,
 * so a Button beside a chip lights the same way.
 *
 * @example <Button variant='quiet' size='icon-sm' aria-label='Dismiss'><X className='size-4' /></Button>
 */
const buttonVariants = cva(
  `inline-flex items-center justify-center rounded-lg ${focusRingClass} ${controlTransitionClass} disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40`,
  {
    variants: {
      variant: {
        default:
          'border border-[var(--border-control)] bg-[var(--surface-2)] text-[var(--text-primary)] shadow-subtle hover-hover:bg-[var(--surface-hover)]',
        active: `border border-[var(--border-control)] bg-[var(--surface-active)] text-[var(--text-primary)] shadow-subtle ${forcedColorsSelectedClass}`,
        ghost: 'text-[var(--text-secondary)] hover-hover:text-[var(--text-primary)]',
        quiet: 'text-[var(--text-secondary)] hover-hover:bg-[var(--surface-hover)]',
      },
      size: {
        sm: 'h-6 gap-1 px-1.5 text-caption',
        md: 'h-8 gap-1.5 px-2.5 text-control',
        icon: `size-7 shrink-0 rounded-full p-0 [&_svg]:[stroke-width:1.25] ${touchHitAreaClass}`,
        'icon-sm': `size-6 shrink-0 rounded-full p-0 [&_svg]:[stroke-width:1.25] ${touchHitAreaClass}`,
      },
      iconPadding: {
        sm: `p-1 ${touchHitAreaClass}`,
        md: `p-1.5 ${touchHitAreaClass}`,
      },
      /** Which side sits on the content edge; see the component docs. */
      edge: { none: '', start: '', end: '' },
      /** A destructive icon action: quiet at rest, the error tint and ink on hover. */
      destructiveHover: { true: '', false: '' },
    },
    compoundVariants: [
      /**
       * A lone glyph is icon content, not text, so the neutral icon buttons paint
       * with `--text-icon-muted` rather than the variant's text color.
       */
      {
        size: ['icon', 'icon-sm'],
        variant: ['quiet', 'ghost'],
        className: 'text-[var(--text-icon-muted)]',
      },
      /** Symmetric icon padding sizes the button to its content, not the text height. */
      { iconPadding: ['sm', 'md'], className: 'h-auto' },
      { edge: 'start', size: ['sm', 'icon'], iconPadding: undefined, className: '-ml-1.5' },
      { edge: 'start', size: 'md', iconPadding: undefined, className: '-ml-2.5' },
      { edge: 'start', size: 'icon-sm', iconPadding: undefined, className: '-ml-1.25' },
      { edge: 'end', size: ['sm', 'icon'], iconPadding: undefined, className: '-mr-1.5' },
      { edge: 'end', size: 'md', iconPadding: undefined, className: '-mr-2.5' },
      { edge: 'end', size: 'icon-sm', iconPadding: undefined, className: '-mr-1.25' },
      { edge: 'start', iconPadding: 'sm', className: '-ml-1' },
      { edge: 'start', iconPadding: 'md', className: '-ml-1.5' },
      { edge: 'end', iconPadding: 'sm', className: '-mr-1' },
      { edge: 'end', iconPadding: 'md', className: '-mr-1.5' },
      /** The bordered button sinks when pressed; `quiet` and `ghost` only tint. */
      { variant: ['default', 'active'], className: pressScaleClass },
      { destructiveHover: true, className: destructiveHoverClass },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'md',
      edge: 'none',
    },
  }
)

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Reserves a 44px mobile hit target while preserving the button's visible size. */
  mobileCompact?: boolean
  /**
   * Symmetric padding for icon actions whose content or layout determines their size.
   * Preserves the selected size's typography, corner radius and icon stroke.
   * Omit for the standard size padding, including the fixed icon sizes.
   * @example <Button variant='ghost' iconPadding='sm' aria-label='Copy'><Clipboard /></Button>
   */
  iconPadding?: VariantProps<typeof buttonVariants>['iconPadding']
  /** Why a disabled button is unavailable: it stays focusable and shows this as its tooltip. */
  disabledReason?: string
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      iconPadding,
      edge,
      destructiveHover,
      mobileCompact,
      disabledReason,
      type = 'button',
      children,
      ...props
    },
    ref
  ) => {
    const blocked = Boolean(props.disabled && disabledReason)
    const own = blocked ? blockDisabledControl(props) : props
    const iconOnly = size === 'icon' || size === 'icon-sm' || iconPadding != null
    const { triggerProps, tooltip } = useControlTooltip(
      blocked ? disabledReason : iconOnly ? props['aria-label'] : undefined,
      blocked,
      own
    )
    return (
      <MobileTouchTarget enabled={Boolean(mobileCompact)}>
        <button
          ref={ref}
          type={type}
          className={cn(
            buttonVariants({ variant, size, iconPadding, edge, destructiveHover }),
            mobileCompact && mobileTouchTargetClass,
            className
          )}
          {...own}
          {...triggerProps}
        >
          {children}
          {tooltip}
        </button>
      </MobileTouchTarget>
    )
  }
)

Button.displayName = 'Button'

/** Keys that press a button or open the menu a trigger owns. */
const ACTIVATION_KEYS = new Set(['Enter', ' ', 'ArrowDown', 'ArrowUp'])

/** Like a natively disabled button, a click neither acts nor reaches the row around it. */
const preventActivation = (event: MouseEvent) => {
  event.preventDefault()
  event.stopPropagation()
}

/**
 * A disabled control that explains itself stays focusable: `aria-disabled` instead of `disabled`,
 * with activation (click, Enter, Space, a trigger's pointer-down and arrow keys) swallowed and never
 * forwarded, so a menu trigger can't open from the keyboard either.
 */
export function blockDisabledControl<P extends ButtonHTMLAttributes<HTMLButtonElement>>(
  props: P
): P {
  return {
    ...props,
    disabled: undefined,
    'aria-disabled': true,
    onClick: preventActivation,
    onPointerDown: undefined,
    onMouseDown: undefined,
    onKeyDown: (event) => {
      if (ACTIVATION_KEYS.has(event.key)) event.preventDefault()
    },
  }
}

export { Button, buttonVariants }
