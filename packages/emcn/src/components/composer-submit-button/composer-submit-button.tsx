import { forwardRef } from 'react'
import { ArrowUp, StopFilled } from '../../icons'
import { cn } from '../../lib/cn'
import { Button, type ButtonProps } from '../button/button'
import { controlTransitionClass, focusRingOnFillClass, forcedColorsEdgeClass } from '../chip/chrome'

interface ComposerSubmitButtonProps extends Omit<
  ButtonProps,
  'variant' | 'size' | 'children' | 'onClick' | 'aria-label'
> {
  /** Whether the composer has something to send. Without it the arrow dims and is disabled. */
  canSubmit: boolean
  onSubmit: () => void
  /** While running, the button shows the stop square and calls `onStop`. */
  running?: boolean
  onStop?: () => void
  /** @default 'Send message' */
  submitLabel?: string
  /** @default 'Stop generation' */
  stopLabel?: string
}

/**
 * The one round send/stop action at the end of every composer and search field: a 28px
 * primary circle with the up arrow, or the stop square while a run is in progress. With nothing
 * to send the circle dims once, to 40%; `disabled` only blocks the click, so a populated
 * composer keeps its look while a run elsewhere holds submission. The circle keeps its size
 * when touch enlarges the target. As Paper's send does, the circle rests in the solid ink
 * (`--surface-primary-hover`) and lifts to the primary fill on hover: the reverse of a primary
 * `Button`. The circle, not the touch-sized button, takes the hover and the press sink: the
 * `hover-hover` gating (a fine pointer, not while disabled) and `pressScaleClass`, spelled as
 * `group-*` variants since `hover-hover` cannot compound.
 *
 * @example <ComposerSubmitButton canSubmit={canSubmit} onSubmit={send} running={streaming} onStop={stop} />
 */
export const ComposerSubmitButton = forwardRef<HTMLButtonElement, ComposerSubmitButtonProps>(
  (
    {
      canSubmit,
      onSubmit,
      running = false,
      onStop,
      submitLabel = 'Send message',
      stopLabel = 'Stop generation',
      className,
      disabled,
      ...props
    },
    ref
  ) => {
    const active = running || canSubmit
    return (
      <Button
        {...props}
        ref={ref}
        type='button'
        variant='ghost'
        size='md'
        aria-label={running ? stopLabel : submitLabel}
        disabled={disabled || !active}
        onClick={() => (running ? onStop?.() : onSubmit())}
        className={cn(
          'group/composer-submit size-auto shrink-0 rounded-full border-0 p-0 disabled:opacity-100 max-md:pointer-coarse:min-h-11 max-md:pointer-coarse:min-w-11',
          focusRingOnFillClass,
          className
        )}
      >
        <span
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-primary-hover)] text-[var(--text-inverse)] motion-safe:group-active/composer-submit:group-enabled/composer-submit:scale-97',
            controlTransitionClass,
            forcedColorsEdgeClass,
            active
              ? '[@media(hover:hover)_and_(pointer:fine)]:group-hover/composer-submit:group-enabled/composer-submit:bg-[var(--surface-primary)]'
              : 'opacity-40'
          )}
        >
          {running ? (
            <StopFilled className='block size-3.5 fill-current' />
          ) : (
            <ArrowUp className='block size-4' />
          )}
        </span>
      </Button>
    )
  }
)

ComposerSubmitButton.displayName = 'ComposerSubmitButton'
