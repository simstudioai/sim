import { ACTIVITY_LABEL_CLASS } from '@/components/ui/activity-status'
import { ShimmerText } from '@/components/ui/shimmer-text'

interface PendingTagIndicatorProps {
  /** Activity phrase next to the loader; crossfades on change. */
  label: string
}

/**
 * Renders the turn-level activity shimmer.
 */
export function PendingTagIndicator({ label }: PendingTagIndicatorProps) {
  return (
    <div role='status' className='animate-stream-fade-in'>
      <ShimmerText className={ACTIVITY_LABEL_CLASS}>{label}</ShimmerText>
    </div>
  )
}
