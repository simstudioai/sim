import { forwardRef, type InputHTMLAttributes, type MouseEventHandler, type ReactNode } from 'react'
import { ArrowRight, cn, focusRingClass, focusRingOutsetClass, Tooltip } from '@sim/emcn'

export const INTERACTION_CARD_ROW_CLASSES = cn(
  'flex min-h-7.5 items-center gap-2 rounded-lg px-2 py-[5px] text-left transition-colors',
  focusRingClass
)

/** A one-action row standing on its own in the transcript, in the card's chrome. */
export const INTERACTION_CARD_BUTTON_CLASSES = cn(
  'flex w-full items-center gap-2 rounded-2xl bg-[var(--surface-tint)] px-4 py-2.5 text-left transition-colors',
  focusRingClass
)

const INTERACTION_CARD_INPUT_ROW_CLASSES =
  'flex h-7.5 items-center gap-2 rounded-lg border border-[var(--border-control)] bg-[var(--bg)] px-2'

const INTERACTION_CARD_TEXT_INPUT_CLASSES =
  'min-w-0 flex-1 border-0 bg-transparent p-0 text-[var(--text-primary)] text-sm outline-hidden placeholder:text-[var(--text-muted)] disabled:cursor-not-allowed'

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
 * Shared chat-inline card chrome for terminal UI tags that need user input.
 * Question choices and credential controls use this same shell so their
 * spacing, surface, and header remain visually identical.
 */
export function InteractionCard({ children, title, actions, className }: InteractionCardProps) {
  return (
    <div
      data-interaction-card
      className={cn(
        'flex flex-col gap-2 rounded-2xl bg-[var(--surface-tint)] px-4 py-2.5',
        className
      )}
    >
      {title !== undefined && (
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <p className='min-w-0 flex-1 text-sm break-words text-[var(--text-primary)]'>{title}</p>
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

/** Shared answered-state layout used by questions and credential requests. */
export function InteractionCardRecap({ items }: InteractionCardRecapProps) {
  return (
    <InteractionCard>
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`} className='flex flex-col gap-0.5'>
          <p className='text-caption leading-4.5 text-[var(--text-muted)]'>{item.label}</p>
          <div className='flex flex-col gap-0.5 text-sm text-[var(--text-primary)]'>
            {item.values.map((value, valueIndex) => (
              <p key={`${value}-${valueIndex}`}>{value}</p>
            ))}
          </div>
        </div>
      ))}
    </InteractionCard>
  )
}

export interface InteractionCardInputRowProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'className'
> {
  divided?: boolean
  leading?: ReactNode
  trailing?: ReactNode
  inputClassName?: string
}

/** Shared inline-input row used by question free text and credential secrets. */
export const InteractionCardInputRow = forwardRef<HTMLInputElement, InteractionCardInputRowProps>(
  ({ divided = false, leading, trailing, inputClassName, ...inputProps }, ref) => (
    <div className={cn(INTERACTION_CARD_INPUT_ROW_CLASSES, divided && 'mt-0.5')}>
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

interface InteractionCardSubmitButtonProps {
  /** The button's name, and its tooltip unless `tooltip` says what it is doing. */
  label: string
  tooltip?: string
  disabled: boolean
  onClick: () => void
}

/** The arrow that submits an input row, in its `trailing` slot; it brightens once it can submit. */
export function InteractionCardSubmitButton({
  label,
  tooltip = label,
  disabled,
  onClick,
}: InteractionCardSubmitButtonProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type='button'
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className={cn('disabled:cursor-default', focusRingOutsetClass)}
        >
          <ArrowRight
            className={cn(
              'size-4 shrink-0 transition-colors',
              disabled ? 'text-[var(--text-icon)]' : 'text-[var(--text-primary)]'
            )}
          />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Content>{tooltip}</Tooltip.Content>
    </Tooltip.Root>
  )
}

interface InteractionCardActionRowProps {
  divided?: boolean
  trailing?: ReactNode
  label: string
  leading?: ReactNode
  disabled?: boolean
  onClick: MouseEventHandler<HTMLButtonElement>
}

/** Shared terminal action row used for question and credential submission. */
export function InteractionCardActionRow({
  label,
  leading,
  divided = true,
  trailing,
  disabled = false,
  onClick,
}: InteractionCardActionRowProps) {
  return (
    <button
      type='button'
      disabled={disabled}
      onClick={onClick}
      className={cn(
        INTERACTION_CARD_ROW_CLASSES,
        'w-full',
        divided && 'mt-0.5',
        disabled ? 'cursor-not-allowed' : 'hover-hover:bg-[var(--surface-hover)]'
      )}
    >
      {leading}
      <span
        className={cn(
          'flex-1 truncate text-sm',
          disabled ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
        )}
      >
        {label}
      </span>
      {trailing ?? <ArrowRight className='size-4 shrink-0 text-[var(--text-icon)]' />}
    </button>
  )
}
