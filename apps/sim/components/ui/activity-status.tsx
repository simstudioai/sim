import type { ReactNode } from 'react'
import { cn, OverflowText } from '@sim/emcn'
import { ShimmerText } from '@/components/ui/shimmer-text'

/** The icon column every activity row shares, sized for the default 14px icon. */
export const ACTIVITY_ICON_SLOT_CLASS = 'flex size-[14px] shrink-0 items-center justify-center'

/** An activity row: the icon column, then the text column one `gap-2` to its right. */
export const ACTIVITY_ROW_CLASS = 'flex min-w-0 items-center gap-2'

/** Chat text secondary to the answer: steps, footers, notes and recaps. */
export const QUIET_TEXT_CLASS = 'text-[var(--text-muted)] dark:text-[var(--text-icon)]'

/** {@link QUIET_TEXT_CLASS}, with a shimmer that rests on the same ink. */
const ACTIVITY_MUTED_CLASS = cn(
  QUIET_TEXT_CLASS,
  '[--shimmer-rest:var(--text-muted)] dark:[--shimmer-rest:var(--text-icon)]'
)

/** Activity label text, muted until the row is hovered. */
export const ACTIVITY_LABEL_CLASS = cn(
  ACTIVITY_MUTED_CLASS,
  'text-sm leading-5 group-hover/agent:text-[var(--text-body)]'
)

/** A state named at the row's end, such as "Running" or "Failed". */
export interface ActivityStatusTag {
  label: string
  intent: 'info' | 'danger' | 'warning' | 'neutral'
}

/** Each intent's ink, over a tenth of itself, as the platform's status tags are set. */
const TAG_INTENT_CLASS: Record<ActivityStatusTag['intent'], string> = {
  info: 'text-[var(--brand-blue)] bg-[color-mix(in_srgb,var(--brand-blue)_10%,transparent)]',
  danger: 'text-[var(--text-error)] bg-[color-mix(in_srgb,var(--text-error)_10%,transparent)]',
  warning: 'text-[var(--warning)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)]',
  neutral: 'text-[var(--text-muted)] bg-[var(--surface-5)]',
}

export interface ActivityStatusProps {
  label: string
  isActive: boolean
  icon?: ReactNode
  tag?: ActivityStatusTag
}

/** Inline tool status with the shared shimmer while active. */
export function ActivityStatus({ label, isActive, icon, tag }: ActivityStatusProps) {
  return (
    <span role='status' className={cn(ACTIVITY_ROW_CLASS, tag && 'w-full')}>
      {icon && (
        <span
          aria-hidden='true'
          className={cn(ACTIVITY_ICON_SLOT_CLASS, 'text-[var(--text-icon)]')}
        >
          {icon}
        </span>
      )}
      <OverflowText
        label={label}
        className={ACTIVITY_LABEL_CLASS}
        focusTarget='nearest-interactive'
      >
        {isActive ? <ShimmerText>{label}</ShimmerText> : undefined}
      </OverflowText>
      {tag && (
        <span
          className={cn(
            'ml-auto shrink-0 rounded-[6px] px-2 text-sm leading-5',
            TAG_INTENT_CLASS[tag.intent]
          )}
        >
          {tag.label}
        </span>
      )}
    </span>
  )
}

interface ActivityTextColumnProps {
  children: ReactNode
}

/**
 * Places content in the activity text column by reserving the icon column, so
 * it lines up with every row's label without a hand-tuned offset.
 */
export function ActivityTextColumn({ children }: ActivityTextColumnProps) {
  return (
    <div className='flex min-w-0 items-start gap-2'>
      <span aria-hidden='true' className={ACTIVITY_ICON_SLOT_CLASS} />
      <div className='min-w-0 flex-1'>{children}</div>
    </div>
  )
}
