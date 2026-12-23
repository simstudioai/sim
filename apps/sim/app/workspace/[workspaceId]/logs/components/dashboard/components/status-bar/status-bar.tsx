import { memo, useMemo, useState } from 'react'
import { cn, handleKeyboardActivation } from '@sim/emcn'
import {
  type SegmentSelectionMode,
  useDashboardSegments,
} from '@/app/workspace/[workspaceId]/logs/components/dashboard/dashboard-segments-context'

export interface StatusBarSegment {
  successRate: number
  hasExecutions: boolean
  totalExecutions: number
  successfulExecutions: number
  timestamp: string
}

interface StatusBarInnerProps {
  segments: StatusBarSegment[]
  selectedSegmentIndices: number[] | null
  onSegmentClick: (
    workflowId: string,
    index: number,
    timestamp: string,
    mode: SegmentSelectionMode
  ) => void
  workflowId: string
  segmentDurationMs: number
  preferBelow?: boolean
}

function StatusBarInner({
  segments,
  selectedSegmentIndices,
  onSegmentClick,
  workflowId,
  segmentDurationMs,
  preferBelow = false,
}: StatusBarInnerProps) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)

  const labels = useMemo(() => {
    return segments.map((segment) => {
      const start = new Date(segment.timestamp)
      const end = new Date(start.getTime() + (segmentDurationMs || 0))
      const rangeLabel = Number.isNaN(start.getTime())
        ? ''
        : `${start.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} – ${end.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' })}`
      return {
        rangeLabel,
        successLabel: `${segment.successRate.toFixed(1)}%`,
        countsLabel: `${segment.successfulExecutions ?? 0}/${segment.totalExecutions ?? 0} succeeded`,
      }
    })
  }, [segments, segmentDurationMs])

  return (
    <div className='relative'>
      <div
        className='flex items-stretch gap-0.5 select-none'
        onMouseLeave={() => setHoverIndex(null)}
      >
        {segments.map((segment, i) => {
          const isSelected = Array.isArray(selectedSegmentIndices)
            ? selectedSegmentIndices.includes(i)
            : false

          let color: string
          let hoverBrightness: string
          if (!segment.hasExecutions) {
            color = 'bg-[var(--surface-5)]'
            hoverBrightness = 'hover-hover:bg-[var(--surface-active)]'
          } else if (segment.successRate === 100) {
            color = 'bg-[var(--badge-success-text)]'
            hoverBrightness = 'hover-hover:brightness-106'
          } else if (segment.successRate >= 95) {
            color = 'bg-[var(--badge-amber-text)]'
            hoverBrightness = 'hover-hover:brightness-106'
          } else {
            color = 'bg-[var(--badge-error-text)]'
            hoverBrightness = 'hover-hover:brightness-106'
          }

          return (
            <div
              key={i}
              role='button'
              tabIndex={0}
              aria-pressed={isSelected}
              className={cn(
                'h-6 flex-1 cursor-pointer rounded-sm transition-all',
                color,
                hoverBrightness,
                isSelected
                  ? 'relative z-10 scale-105 shadow-xs ring-1 ring-[var(--text-muted)]'
                  : 'relative z-0'
              )}
              aria-label={`Segment ${i + 1}`}
              onMouseEnter={() => setHoverIndex(i)}
              onMouseDown={(e) => {
                e.preventDefault()
              }}
              onClick={(e) => {
                e.stopPropagation()
                const mode = e.shiftKey ? 'range' : e.metaKey || e.ctrlKey ? 'toggle' : 'single'
                onSegmentClick(workflowId, i, segment.timestamp, mode)
              }}
              onKeyDown={(event) =>
                handleKeyboardActivation(event, () =>
                  onSegmentClick(workflowId, i, segment.timestamp, 'single')
                )
              }
            />
          )
        })}
      </div>

      {hoverIndex !== null && segments[hoverIndex] && (
        <div
          className={cn(
            'pointer-events-none absolute z-20 w-max -translate-x-1/2 rounded-xl border border-[var(--border)] bg-[var(--surface-popup)] px-2 py-1.5 text-center text-caption whitespace-nowrap shadow-medium',
            !preferBelow && '-translate-y-full'
          )}
          style={{
            left: `${((hoverIndex + 0.5) / (segments.length || 1)) * 100}%`,
            top: preferBelow ? '100%' : 0,
            marginTop: preferBelow ? 8 : -8,
          }}
        >
          {segments[hoverIndex].hasExecutions ? (
            <div>
              <div className='text-[var(--text-primary)]'>{labels[hoverIndex].successLabel}</div>
              <div className='text-[var(--text-muted)]'>{labels[hoverIndex].countsLabel}</div>
              {labels[hoverIndex].rangeLabel && (
                <div className='mt-0.5 text-[var(--text-muted)]'>
                  {labels[hoverIndex].rangeLabel}
                </div>
              )}
            </div>
          ) : (
            <div className='text-[var(--text-muted)]'>{labels[hoverIndex].rangeLabel}</div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Custom equality function for the memoized StatusBar body.
 * Performs structural comparison of segments array to avoid re-renders
 * when poll data returns new object references with identical content.
 */
function areStatusBarPropsEqual(prev: StatusBarInnerProps, next: StatusBarInnerProps): boolean {
  if (prev.workflowId !== next.workflowId) return false
  if (prev.segmentDurationMs !== next.segmentDurationMs) return false
  if (prev.preferBelow !== next.preferBelow) return false
  if (prev.onSegmentClick !== next.onSegmentClick) return false

  if (prev.selectedSegmentIndices !== next.selectedSegmentIndices) {
    if (!prev.selectedSegmentIndices || !next.selectedSegmentIndices) return false
    if (prev.selectedSegmentIndices.length !== next.selectedSegmentIndices.length) return false
    for (let i = 0; i < prev.selectedSegmentIndices.length; i++) {
      if (prev.selectedSegmentIndices[i] !== next.selectedSegmentIndices[i]) return false
    }
  }

  if (prev.segments !== next.segments) {
    if (prev.segments.length !== next.segments.length) return false
    for (let i = 0; i < prev.segments.length; i++) {
      const ps = prev.segments[i]
      const ns = next.segments[i]
      if (
        ps.successRate !== ns.successRate ||
        ps.hasExecutions !== ns.hasExecutions ||
        ps.totalExecutions !== ns.totalExecutions ||
        ps.successfulExecutions !== ns.successfulExecutions ||
        ps.timestamp !== ns.timestamp
      ) {
        return false
      }
    }
  }

  return true
}

const MemoizedStatusBar = memo(StatusBarInner, areStatusBarPropsEqual)

export interface StatusBarProps {
  segments: StatusBarSegment[]
  workflowId: string
  preferBelow?: boolean
}

/**
 * Status bar for a single workflow row. Reads segment selection state from
 * DashboardSegmentsContext and delegates to a structurally-memoized body so
 * only bars whose selection actually changed re-render.
 */
export function StatusBar({ segments, workflowId, preferBelow = false }: StatusBarProps) {
  const { selectedSegments, onSegmentClick, segmentDurationMs } = useDashboardSegments()

  return (
    <MemoizedStatusBar
      segments={segments}
      selectedSegmentIndices={selectedSegments[workflowId] || null}
      onSegmentClick={onSegmentClick}
      workflowId={workflowId}
      segmentDurationMs={segmentDurationMs}
      preferBelow={preferBelow}
    />
  )
}
