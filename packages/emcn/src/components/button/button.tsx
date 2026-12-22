import { type ButtonHTMLAttributes, forwardRef } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/cn'
import {
  MobileTouchTarget,
  mobileTouchTargetClass,
} from '../mobile-touch-target/mobile-touch-target'

/**
 * Icon-only buttons come in the platform's two control sizes: `size='icon'` is the
 * 30px default control (toolbars, headers) and `size='icon-sm'` the 24px small one
 * (a field's trailing affordance, a toast dismiss, a section-header action). Both
 * drop the text padding and never shrink; the small one tightens the radius to
 * `rounded-sm`. The glyph is sized at the call site.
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
  'inline-flex items-center justify-center rounded-md outline-hidden transition-colors focus:outline-hidden focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-40',
  {
    variants: {
      variant: {
        default:
          'border border-[var(--border)] bg-[var(--surface-4)] text-[var(--text-secondary)] hover-hover:border-[var(--border-1)] hover-hover:bg-[var(--surface-6)] hover-hover:text-[var(--text-primary)] dark:hover-hover:bg-[var(--surface-5)]',
        active:
          'border border-[var(--border-1)] bg-[var(--surface-5)] text-[var(--text-primary)] hover-hover:border-[var(--border-1)] hover-hover:bg-[var(--surface-6)] hover-hover:text-[var(--text-primary)] dark:hover-hover:bg-[var(--border-1)]',
        '3d': 'border-t border-r border-l border-[var(--border-1)] text-[var(--text-tertiary)] shadow-[0_2px_0_0_var(--border-1)] transition-[transform,box-shadow,color] hover-hover:-translate-y-0.5 hover-hover:text-[var(--text-primary)] hover-hover:shadow-[0_4px_0_0_var(--border-1)]',
        primary:
          'bg-[var(--surface-primary)] text-[var(--text-inverse)] hover-hover:bg-[var(--surface-primary-hover)]',
        ghost: 'text-[var(--text-secondary)] hover-hover:text-[var(--text-primary)]',
        subtle: 'text-[var(--text-body)] hover-hover:bg-[var(--surface-hover)]',
        quiet: 'text-[var(--text-secondary)] hover-hover:bg-[var(--surface-hover)]',
      },
      size: {
        sm: 'px-1.5 py-1 text-caption',
        md: 'px-2 py-1.5 text-caption',
        icon: 'size-[30px] shrink-0 p-0 [&_svg]:[stroke-width:1.25]',
        'icon-sm': 'size-[24px] shrink-0 rounded-sm p-0 [&_svg]:[stroke-width:1.25]',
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
