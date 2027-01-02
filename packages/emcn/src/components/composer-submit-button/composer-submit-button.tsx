import { forwardRef } from 'react'
import { ArrowUp, StopFilled } from '../../icons'
import { cn } from '../../lib/cn'
import { Button, type ButtonProps } from '../button/button'
import { controlTransitionClass, focusRingOnFillClass, forcedColorsEdgeClass } from '../chip/chrome'

interface ComposerSubmitButtonProps extends Omit<
  ButtonProps,
  'variant' | 'size' | 'iconPadding' | 'children' | 'onClick' | 'aria-label'
> {
  /** Whether the composer has something to send. Without it the arrow dims and is disabled. */
  canSubmit: boolean
  onSubmit: () => void
  /** While running, the button shows the stop square and calls `onStop`. */
  running?: boolean
  onStop?: () => void
  /**
   * The surface queues a message sent during a run: while running with something to send, the
   * arrow shows beside the stop square and calls `onSubmit`, so a touch phone, where Enter adds a
   * line, can queue too.
   */
  queueable?: boolean
  /** @default 'Send message' */
  submitLabel?: string
  /** @default 'Stop generation' */
  stopLabel?: string
  /** @default 'Queue message' */
  queueLabel?: string
}

interface CircleButtonProps extends Omit<ButtonProps, 'variant' | 'size' | 'children'> {
  glyph: 'send' | 'stop'
  active: boolean
}

/**
 * One 28px primary circle. As Paper's send does, it rests in the solid ink
 * (`--surface-primary-hover`) and lifts to the primary fill on hover: the reverse of a primary
 * `Button`. The circle, not the button around it, takes the hover and the press sink: the
 * `hover-hover` gating (a fine pointer, not while disabled) and `pressScaleClass`, spelled as
 * `group-*` variants since `hover-hover` cannot compound. `iconPadding` sizes the button to the
 * circle and gives it the icon button's label tooltip and touch hit area.
 */
const CircleButton = forwardRef<HTMLButtonElement, CircleButtonProps>(
  ({ glyph, active, className, ...props }, ref) => (
    <Button
      {...props}
      ref={ref}
      type='button'
      variant='ghost'
      iconPadding='sm'
      className={cn(
        'group/composer-submit shrink-0 rounded-full border-0 p-0 disabled:opacity-100 aria-disabled:opacity-100',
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
        {glyph === 'stop' ? (
          <StopFilled className='block size-3.5 fill-current' />
        ) : (
          <ArrowUp className='block size-4' />
        )}
      </span>
    </Button>
  )
)

CircleButton.displayName = 'CircleButton'

/**
 * The one round send/stop action at the end of every composer and search field: the up arrow, or
 * the stop square while a run is in progress, with the arrow beside it when the surface is
 * `queueable` and there is something to send. With nothing to send the arrow dims once, to 40%.
 * `disabled` holds submission (never Stop) without changing the look, so a populated composer
 * keeps it while something else holds the send; `disabledReason` names what, as the tooltip of a
 * control that stays focusable. Each circle shows its label as a tooltip and keeps its 28px size
 * on a touch phone, where an invisible hit area takes the tap.
 *
 * @example <ComposerSubmitButton canSubmit={canSubmit} onSubmit={send} running={streaming} onStop={stop} queueable />
 */
export const ComposerSubmitButton = forwardRef<HTMLButtonElement, ComposerSubmitButtonProps>(
  (
    {
      canSubmit,
      onSubmit,
      running = false,
      onStop,
      queueable = false,
      submitLabel = 'Send message',
      stopLabel = 'Stop generation',
      queueLabel = 'Queue message',
      disabled,
      disabledReason,
      ...props
    },
    ref
  ) => {
    const heldReason = canSubmit && disabled ? disabledReason : undefined
    if (!running) {
      return (
        <CircleButton
          {...props}
          ref={ref}
          glyph='send'
          active={canSubmit}
          aria-label={submitLabel}
          disabled={disabled || !canSubmit}
          disabledReason={heldReason}
          onClick={() => onSubmit()}
        />
      )
    }
    const stop = (
      <CircleButton
        {...props}
        ref={ref}
        glyph='stop'
        active
        aria-label={stopLabel}
        onClick={() => onStop?.()}
      />
    )
    if (!queueable) return stop
    /**
     * One wrapper whether or not the arrow shows, so Stop keeps its node (and focus) as it comes and
     * goes. On a touch phone the gap widens so the two 44px hit areas around the 28px circles never
     * overlap.
     */
    return (
      <span className='flex shrink-0 items-center gap-2 max-md:pointer-coarse:gap-4'>
        {canSubmit && (
          <CircleButton
            glyph='send'
            active
            aria-label={queueLabel}
            disabled={disabled}
            disabledReason={heldReason}
            onClick={() => onSubmit()}
          />
        )}
        {stop}
      </span>
    )
  }
)

ComposerSubmitButton.displayName = 'ComposerSubmitButton'
