import { type ButtonHTMLAttributes, forwardRef } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/cn'
import { focusRingClass } from '../chip/chrome'
import {
  MobileTouchTarget,
  mobileTouchTargetClass,
} from '../mobile-touch-target/mobile-touch-target'

/**
 * Text buttons are the platform's 32px button (`md`, the default: 13px control
 * type, 10px inline padding, the control's 8px radius) or its 24px small step
 * (`sm`). Icon-only buttons are round, like the platform's icon buttons:
 * `size='icon'` is the 28px one (toolbars, headers, a dialog's close) and
 * `size='icon-sm'` the 24px compact one (a field's trailing affordance, a toast
 * dismiss, a section-header action). Both drop the text padding and never shrink.
 * The glyph is sized at the call site.
 *
 * Glyphs also draw one step thinner than the 1.55 the icon set ships, so a lone
 * icon reads as a secondary affordance rather than a piece of UI text.
 *
 * Compose them with `quiet` (the usual choice) or `ghost` (where the surrounding
 * surface owns the hover) — those pairings also pick up the muted icon color.
 * `quiet` and `subtle` hover with `--surface-hover`, the same fill as a bare `Chip`,
 * so a Button beside a chip lights the same way.
 *
 * @example <Button variant='quiet' size='icon-sm' aria-label='Dismiss'><X className='size-[16px]' /></Button>
 */
const buttonVariants = cva(
  `inline-flex items-center justify-center rounded-lg ${focusRingClass} transition-colors disabled:pointer-events-none disabled:opacity-40`,
  {
    variants: {
      variant: {
        default:
          'border border-[var(--border-control)] bg-[var(--surface-2)] text-[var(--text-primary)] shadow-subtle hover-hover:bg-[var(--surface-hover)]',
        active:
          'border border-[var(--border-control)] bg-[var(--surface-active)] text-[var(--text-primary)] shadow-subtle',
        '3d': 'border-t border-r border-l border-[var(--border-1)] text-[var(--text-tertiary)] shadow-[0_2px_0_0_var(--border-1)] transition-[transform,box-shadow,color] hover-hover:-translate-y-0.5 hover-hover:text-[var(--text-primary)] hover-hover:shadow-[0_4px_0_0_var(--border-1)]',
        primary:
          'bg-[var(--surface-primary)] text-[var(--text-inverse)] hover-hover:bg-[var(--surface-primary-hover)]',
        ghost: 'text-[var(--text-secondary)] hover-hover:text-[var(--text-primary)]',
        subtle: 'text-[var(--text-body)] hover-hover:bg-[var(--surface-hover)]',
        quiet: 'text-[var(--text-secondary)] hover-hover:bg-[var(--surface-hover)]',
      },
      size: {
        sm: 'h-6 gap-1 px-1.5 text-caption',
        md: 'h-8 gap-1.5 px-2.5 text-control',
        icon: 'size-7 shrink-0 rounded-full p-0 [&_svg]:[stroke-width:1.25]',
        'icon-sm': 'size-6 shrink-0 rounded-full p-0 [&_svg]:[stroke-width:1.25]',
      },
      iconPadding: {
        sm: 'p-1',
        md: 'p-1.5',
      },
    },
    compoundVariants: [
      /**
       * A lone glyph is icon content, not text, so the neutral icon buttons paint
       * with `--text-icon-muted` rather than the variant's text color. Scoped to
       * the neutral variants: the filled `primary` carries
       * inverse text that must keep winning over its own surface.
       */
      {
        size: ['icon', 'icon-sm'],
        variant: ['quiet', 'ghost'],
        className: 'text-[var(--text-icon-muted)]',
      },
      /** Symmetric icon padding sizes the button to its content, not the text height. */
      { iconPadding: ['sm', 'md'], className: 'h-auto' },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'md',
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
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, iconPadding, mobileCompact, ...props }, ref) => {
    return (
      <MobileTouchTarget enabled={Boolean(mobileCompact)}>
        <button
          ref={ref}
          className={cn(
            buttonVariants({ variant, size, iconPadding }),
            mobileCompact && mobileTouchTargetClass,
            className
          )}
          {...props}
        />
      </MobileTouchTarget>
    )
  }
)

Button.displayName = 'Button'

export { Button }
