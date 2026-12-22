import { forwardRef } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/cn'
import { Button, type ButtonProps } from '../button/button'

/** Shared circular send, stop and search appearance, including the compact chat treatment. */
const composerActionButtonVariants = cva(
  'flex shrink-0 items-center justify-center rounded-full text-[var(--text-inverse)] transition-colors',
  {
    variants: {
      size: {
        sm: 'size-[22px]',
        md: 'size-[30px] border-0',
      },
      active: {
        true: 'bg-[var(--surface-primary)]',
        false: 'bg-[var(--surface-primary)] opacity-40',
      },
    },
    compoundVariants: [
      {
        size: 'md',
        active: true,
        className: 'group-hover/composer-action:bg-[var(--surface-primary-hover)]',
      },
      {
        size: 'sm',
        active: true,
        className:
          '[@media(hover:hover)]:group-hover/composer-action:bg-[var(--surface-primary-hover)]',
      },
    ],
    defaultVariants: { size: 'md', active: true },
  }
)

export interface ComposerActionButtonProps extends Omit<ButtonProps, 'variant' | 'size'> {
  /** Accessible name for the caller's icon action. */
  'aria-label': string
  /** 30px (the platform control) by default; `sm` retains compact chat's 22px geometry and hover treatment. */
  size?: NonNullable<VariantProps<typeof composerActionButtonVariants>['size']>
  /**
   * Whether to show the active fill; inactive dims the same fill as a disabled primary does. Independent of `disabled`: a populated composer
   * can retain its active appearance while execution temporarily prevents submission.
   * @default true
   */
  active?: boolean
}

/**
 * Circular action at the end of a composer or search field. Owns the button appearance;
 * callers retain icons, labels, handlers and submission/streaming conditions.
 * The visible circle keeps its size when a touch layout enlarges the hit target.
 * Forwards the native button ref and props, including Button's native form behavior.
 *
 * @example <ComposerActionButton aria-label='Send' active={canSubmit} disabled={!canSubmit} onClick={onSend}><ArrowUp className='size-[16px]' /></ComposerActionButton>
 */
export const ComposerActionButton = forwardRef<HTMLButtonElement, ComposerActionButtonProps>(
  ({ size, active, className, children, ...props }, ref) => (
    <Button
      {...props}
      ref={ref}
      variant='ghost'
      size='md'
      className={cn(
        'group/composer-action size-auto shrink-0 rounded-full border-0 p-0 max-md:pointer-coarse:min-h-11 max-md:pointer-coarse:min-w-11',
        className
      )}
    >
      <span className={composerActionButtonVariants({ size, active })}>{children}</span>
    </Button>
  )
)

ComposerActionButton.displayName = 'ComposerActionButton'
