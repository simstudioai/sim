import { forwardRef, type InputHTMLAttributes, type MouseEventHandler, type ReactNode } from 'react'
import { Chip, cn } from '@sim/emcn'
import { QUIET_TEXT_CLASS } from '@/components/ui/activity-status'

/**
 * Lets a full-width chip row grow past the 30px pill when its label wraps: an option, a connect
 * control or a saved secret.
 */
export const INTERACTION_CARD_ROW_CLASSES = 'h-auto min-h-[30px] py-[5px]'

const INTERACTION_CARD_TEXT_INPUT_CLASSES =
  'min-w-0 flex-1 border-0 bg-transparent p-0 text-sm leading-5 text-[var(--text-primary)] outline-hidden placeholder:text-[var(--text-muted)] disabled:cursor-not-allowed'

interface InteractionCardRecapItem {
  label: string
  values: readonly string[]
}

interface InteractionCardProps {
  children: ReactNode
  title?: ReactNode
  actions?: ReactNode
  className?: string
}

/**
 * Shared chat-inline card chrome for terminal UI tags that need user input:
 * no border, the neutral tint, a 16px corner. Question choices and credential
 * controls use this same shell so their spacing, surface, and header remain
 * visually identical.
 */
export function InteractionCard({ children, title, actions, className }: InteractionCardProps) {
  return (
    <div
      data-interaction-card
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-2xl bg-[var(--surface-5)] px-4 py-2.5',
        className
      )}
    >
      {title !== undefined && (
        <div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
          <p className='min-w-0 flex-1 text-sm leading-5 break-words text-[var(--text-primary)]'>
            {title}
          </p>
          {actions}
        </div>
      )}
      {children}
    </div>
  )
}

interface InteractionCardRecapProps {
  items: readonly InteractionCardRecapItem[]
}

/**
 * Shared answered-state layout used by questions and credential requests:
 * each prompt in 12px muted text over its answer.
 */
export function InteractionCardRecap({ items }: InteractionCardRecapProps) {
  return (
    <dl data-interaction-card className='flex min-w-0 flex-col gap-2'>
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`} className='flex min-w-0 flex-col gap-[2px]'>
          <dt className={cn('text-caption leading-[18px] break-words', QUIET_TEXT_CLASS)}>
            {item.label}
          </dt>
          {item.values.map((value, valueIndex) => (
            <dd
              key={`${value}-${valueIndex}`}
              className='text-sm leading-5 break-words whitespace-pre-wrap text-[var(--text-primary)]'
            >
              {value}
            </dd>
          ))}
        </div>
      ))}
    </dl>
  )
}

export interface InteractionCardInputRowProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'className'
> {
  leading?: ReactNode
  trailing?: ReactNode
  inputClassName?: string
}

/** Shared text field used by question free text and credential secrets. */
export const InteractionCardInputRow = forwardRef<HTMLInputElement, InteractionCardInputRowProps>(
  ({ leading, trailing, inputClassName, ...inputProps }, ref) => (
    <div
      className={cn(
        'flex h-[30px] w-full min-w-0 items-center gap-2 rounded-[6px] border border-[var(--border)]/50 bg-[var(--bg)] px-2',
        inputProps.disabled && 'cursor-not-allowed'
      )}
    >
      {leading}
      <input
        ref={ref}
        className={cn(INTERACTION_CARD_TEXT_INPUT_CLASSES, inputClassName)}
        {...inputProps}
      />
      {trailing}
    </div>
  )
)
InteractionCardInputRow.displayName = 'InteractionCardInputRow'

interface InteractionCardActionRowProps {
  trailing?: ReactNode
  label: string
  leading?: ReactNode
  disabled?: boolean
  onClick: MouseEventHandler<HTMLButtonElement>
}

/** Shared full-width quiet row button, such as a connect control inside a card. */
export function InteractionCardActionRow({
  label,
  leading,
  trailing,
  disabled = false,
  onClick,
}: InteractionCardActionRowProps) {
  return (
    <Chip
      type='button'
      fullWidth
      disabled={disabled}
      onClick={onClick}
      leftAdornment={leading}
      rightAdornment={trailing}
      className={INTERACTION_CARD_ROW_CLASSES}
    >
      <span className='min-w-0 flex-1 break-words whitespace-normal'>{label}</span>
    </Chip>
  )
}
