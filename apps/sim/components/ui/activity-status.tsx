import type { ReactNode } from 'react'
import { cn, OverflowText } from '@sim/emcn'
import { ShimmerText } from '@/components/ui/shimmer-text'

/** The icon column every activity row shares, sized for the default 16px icon. */
export const ACTIVITY_ICON_SLOT_CLASS = 'flex size-4 shrink-0 items-center justify-center'

/** An activity row: the icon column, then the text column one `gap-2` to its right. */
export const ACTIVITY_ROW_CLASS = 'flex min-w-0 items-center gap-2'

/** Activity label text, muted until the row is hovered. */
const ACTIVITY_LABEL_CLASS =
  'text-[var(--text-muted)] text-control group-hover/agent:text-[var(--text-primary)]'

export interface ActivityStatusProps {
  label: string
  isActive: boolean
  icon?: ReactNode
  /**
   * Make the row a polite live region. Only for a standalone async state, such as a search
   * loading or a review saving: transcript rows stay silent because a chat's one live region,
   * `TurnStatus`, announces the turn, so tool rows never talk over each other.
   */
  announce?: boolean
}

/** Inline activity status with the shared shimmer while active. */
export function ActivityStatus({ label, isActive, icon, announce = false }: ActivityStatusProps) {
  return (
    <span role={announce ? 'status' : undefined} className={ACTIVITY_ROW_CLASS}>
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
        {isActive ? (
          <ShimmerText className='[--shimmer-rest:var(--text-muted)]'>{label}</ShimmerText>
        ) : undefined}
      </OverflowText>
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
