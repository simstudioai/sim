import { cn } from '@sim/emcn'

interface SegmentedMeterProps {
  /** How much of the allowance is consumed, in the same unit as `total`. */
  used: number
  /** The allowance. Consumption beyond it renders in the overage tone. */
  total: number
  /**
   * How many segments to draw. Up to ten seats get one pill per seat so the meter is
   * countable; a larger allotment, like a credit allowance, passes a fixed count and
   * reads as a percentage instead.
   */
  segments: number
  className?: string
}

/** The settings allowance meter, shared by the seats section and the workspace budget. */
export function SegmentedMeter({ used, total, segments, className }: SegmentedMeterProps) {
  /** Both counts are measured against the larger of the two, so an overage has somewhere to render. */
  const scale = Math.max(total, used)
  const filledSegments = scale > 0 ? Math.min(segments, Math.round((used / scale) * segments)) : 0
  const allowedSegments = scale > 0 ? Math.round((total / scale) * segments) : 0

  return (
    <div className={cn('flex items-center gap-1', className)} aria-hidden='true'>
      {Array.from({ length: segments }).map((_, index) => {
        const isFilled = index < filledSegments
        const isOverage = index >= allowedSegments && isFilled
        return (
          <div
            key={index}
            className={cn(
              'h-1.5 flex-1 rounded-full transition-colors',
              isOverage
                ? 'bg-[var(--warning)]'
                : isFilled
                  ? 'bg-[var(--indicator-seat-filled)]'
                  : 'bg-[var(--border)]'
            )}
          />
        )
      })}
    </div>
  )
}
