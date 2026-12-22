import { cn } from '@sim/emcn'
import { ACTIVITY_LABEL_CLASS } from '@/components/ui/activity-status'
import { ShimmerText } from '@/components/ui/shimmer-text'

interface PendingTagIndicatorProps {
  /** The activity phrase, which fades in when it changes. */
  label: string
}

/**
 * Renders the turn-level activity shimmer.
 */
export function PendingTagIndicator({ label }: PendingTagIndicatorProps) {
  return (
    <div role='status'>
      <ShimmerText key={label} className={cn(ACTIVITY_LABEL_CLASS, 'animate-stream-fade-in')}>
        {label}
      </ShimmerText>
    </div>
  )
}
