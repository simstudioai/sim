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
      <ShimmerText className='text-base leading-5 [--shimmer-rest:var(--text-tertiary)]'>
        {label}
      </ShimmerText>
    </div>
  )
}
