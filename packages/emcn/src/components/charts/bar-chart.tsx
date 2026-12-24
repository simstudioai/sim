'use client'

import { memo, useId, useMemo, useState } from 'react'
import { cn } from '../../lib/cn'
import { EmptyLine } from '../empty-line/empty-line'
import { ChartDataTable } from './data-table'
import {
  formatChartCompactNumber,
  formatChartDate,
  formatChartLatency,
  formatChartTimestamp,
} from './format'
import {
  CHART_AXIS_LABEL_GAP,
  CHART_DEFAULT_HEIGHT,
  CHART_TICK_FILL,
  CHART_TICK_FONT_SIZE,
  formatTimeTick,
  resolveBarTickValues,
  resolveChartPadding,
  resolveSpanMs,
  resolveTimeTickIndices,
} from './geometry'
import {
  ChartTooltip,
  ChartTooltipRow,
  estimateTooltipHeight,
  estimateTooltipWidth,
  positionChartTooltip,
} from './tooltip'
import { useChartWidth } from './use-chart-theme'

interface BarChartPoint {
  timestamp: string
  value: number
}

/** One layer of a stacked chart. Every layer shares the first layer's buckets, by index. */
export interface BarChartSeries {
  id: string
  label: string
  color: string
  data: BarChartPoint[]
}

interface BarChartBaseProps {
  /** Pass `''` for the caller-owned-wrapper form, mirroring {@link LineChart}. */
  label: string
  /** The screen-reader name of the chart's data table; defaults to `label`. Set it when `label` is `''`. */
  accessibleName?: string
  /** `''` | `'%'` | `'ms'` | `'latency'` | `'credits'` — drives tick and tooltip formatting. */
  unit?: string
  height?: number
  /** Display bucket dates in this zone; omitted uses the viewer’s local zone. */
  timeZone?: string
  /** Calendar buckets retain date labels even for a single day. */
  xAxisFormat?: 'auto' | 'date'
  /** Bucket drawn at full opacity, e.g. the period in progress. */
  highlightIndex?: number
}

interface SingleSeriesBarChartProps extends BarChartBaseProps {
  data: BarChartPoint[]
  color: string
  series?: never
  highlightedSeriesId?: never
}

interface StackedBarChartProps extends BarChartBaseProps {
  /** Drawn bottom-up in this order, which should be the legend's order. */
  series: BarChartSeries[]
  /** Dims every other layer, e.g. while its legend entry is hovered. */
  highlightedSeriesId?: string | null
  data?: never
  color?: never
}

export type BarChartProps = SingleSeriesBarChartProps | StackedBarChartProps

/**
 * Tick and tooltip text for a bucket's value, in the caller's unit. `exact` is for
 * the tooltip, where a figure is read in full rather than fitted to the axis gutter.
 */
function formatBarValue(
  value: number | undefined,
  unit: string | undefined,
  { exact = false }: { exact?: boolean } = {}
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const suffix = (unit ?? '').toLowerCase()
  if (suffix.includes('%')) return `${value.toFixed(1)}%`
  if (suffix === 'latency') return formatChartLatency(value)
  if (suffix.includes('ms')) return `${Math.round(value)}ms`
  if (suffix === 'credits' && !exact) return formatChartCompactNumber(value)
  return `${Math.round(value).toLocaleString()}${suffix === 'credits' ? '' : (unit ?? '')}`
}

/** Discrete time buckets using the shared chart geometry and tooltip; one layer or a stack. */
function BarChartComponent(props: BarChartProps) {
  const {
    label,
    accessibleName,
    unit,
    height = CHART_DEFAULT_HEIGHT,
    highlightIndex,
    timeZone,
    xAxisFormat = 'auto',
  } = props
  const isStacked = props.series !== undefined
  const highlightedSeriesId = props.highlightedSeriesId ?? null
  const uniqueId = useId().replace(/:/g, '')
  const [containerRef, containerWidth] = useChartWidth()
  const width = containerWidth ?? 0
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null)

  const hasExternalWrapper = !label

  const layers = useMemo<BarChartSeries[]>(
    () =>
      props.series ?? [
        { id: 'value', label: unit || 'Value', color: props.color, data: props.data },
      ],
    [props.series, props.color, props.data, unit]
  )
  const buckets = layers[0]?.data ?? []

  const totals = useMemo(
    () =>
      buckets.map((_, index) =>
        layers.reduce((sum, layer) => sum + Math.max(0, layer.data[index]?.value ?? 0), 0)
      ),
    [buckets, layers]
  )

  const tickValues = resolveBarTickValues(Math.max(...totals, 0))
  const maxValue = tickValues[tickValues.length - 1]
  const tickLabels = tickValues.map((value) =>
    value === 0 ? '0' : unit ? formatBarValue(value, unit) : formatChartCompactNumber(value)
  )
  const padding = resolveChartPadding(tickLabels)
  const chartWidth = width - padding.left - padding.right
  const chartHeight = height - padding.top - padding.bottom

  const slot = buckets.length > 0 ? Math.max(1, chartWidth) / buckets.length : 0
  const barWidth = Math.max(1, Math.min(24, slot * 0.7))

  /** Derive the hovered slot after resizing so the index stays within the current geometry. */
  const hoverIndex =
    hoverPos === null || buckets.length === 0 || slot <= 0
      ? null
      : Math.max(0, Math.min(buckets.length - 1, Math.floor((hoverPos.x - padding.left) / slot)))

  const columns = useMemo(
    () =>
      buckets.map((point, index) => {
        const x = padding.left + slot * index + (slot - barWidth) / 2
        const total = totals[index] ?? 0
        const baseline = height - padding.bottom
        const columnHeight = (total / maxValue) * chartHeight
        const top = baseline - columnHeight
        let cursor = baseline
        const segments = layers.flatMap((layer) => {
          const value = Math.max(0, layer.data[index]?.value ?? 0)
          if (value <= 0 || total <= 0) return []
          const segmentHeight = (value / total) * columnHeight
          cursor -= segmentHeight
          return [{ layer, y: cursor, height: segmentHeight }]
        })
        return { x, top, height: columnHeight, point, segments }
      }),
    [
      buckets,
      totals,
      layers,
      slot,
      barWidth,
      maxValue,
      chartHeight,
      height,
      padding.left,
      padding.bottom,
    ]
  )

  if (containerWidth === null) {
    return (
      <div
        ref={containerRef}
        className={cn(
          'w-full',
          !hasExternalWrapper && 'rounded-lg border bg-[var(--surface-1)] p-4'
        )}
        style={{ height }}
      />
    )
  }

  if (buckets.length === 0) {
    return (
      /** Keeps the measurement ref: dropping it here left the observer watching a */
      /** detached node, so a resize while empty was never seen and the next non-empty */
      /** render laid out at the stale width. */
      <div
        ref={containerRef}
        className={cn(
          'flex w-full items-center justify-center',
          !hasExternalWrapper && 'rounded-lg border bg-[var(--surface-1)] p-4'
        )}
        style={{ height }}
      >
        <EmptyLine>No data in this time range</EmptyLine>
      </div>
    )
  }

  const spanMs = resolveSpanMs(buckets)
  const tickIndices = resolveTimeTickIndices(buckets.length, Math.max(1, chartWidth))

  /** Opacity for one segment, combining the legend highlight with the hovered and current bucket. */
  const segmentOpacity = (layerId: string, index: number): number => {
    if (highlightedSeriesId !== null && highlightedSeriesId !== layerId) return 0.2
    if (highlightIndex !== undefined && highlightIndex !== index) return 0.55
    if (hoverIndex !== null && hoverIndex !== index) return 0.75
    return 1
  }

  return (
    <div
      ref={containerRef}
      className={cn(
        /** Scroll below the minimum plot width without introducing a vertical scrollbar. */
        'w-full overflow-x-auto overflow-y-hidden',
        !hasExternalWrapper && 'rounded-lg border bg-[var(--surface-1)] p-4 shadow-subtle'
      )}
    >
      {!hasExternalWrapper && (
        <div className='mb-3 flex items-center gap-3'>
          <h4 className='text-sm text-[var(--text-primary)]'>{label}</h4>
        </div>
      )}
      <div className='relative' style={{ width, height }}>
        <ChartDataTable
          label={accessibleName || label || 'Values by date'}
          series={layers}
          timeZone={timeZone}
          xAxisFormat={xAxisFormat}
        />
        <svg
          aria-hidden='true'
          width={width}
          height={height}
          className='overflow-hidden'
          onMouseMove={(e) => {
            if (columns.length === 0 || slot <= 0) return
            const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
            setHoverPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
          }}
          onMouseLeave={() => setHoverPos(null)}
        >
          {tickValues.map((value, index) => {
            const y = height - padding.bottom - (value / maxValue) * chartHeight
            return (
              <g key={value}>
                <line
                  x1={padding.left}
                  y1={y}
                  x2={width - padding.right}
                  y2={y}
                  stroke='var(--border)'
                  strokeOpacity={value === 0 ? 0.5 : 0.35}
                  strokeDasharray={value === 0 ? undefined : '2 4'}
                />
                <text
                  x={padding.left - CHART_AXIS_LABEL_GAP}
                  y={y}
                  dominantBaseline='middle'
                  textAnchor='end'
                  fontSize={CHART_TICK_FONT_SIZE}
                  fill={CHART_TICK_FILL}
                >
                  {tickLabels[index]}
                </text>
              </g>
            )
          })}

          {/**
           * Each column is one bar: its segments are square and clipped to a single
           * rounded outline, so only the bar's ends are rounded and a stack reads as one
           * shape split by color. A segment reaches half a pixel below its own bottom so
           * the one beneath never shows an anti-aliased seam through the join.
           */}
          <defs>
            {columns.map((column, index) =>
              column.segments.length === 0 ? null : (
                <clipPath
                  key={`${uniqueId}-column-${column.point.timestamp}`}
                  id={`${uniqueId}-column-${index}`}
                >
                  <rect
                    x={column.x}
                    y={column.top}
                    width={barWidth}
                    height={column.height}
                    rx='2'
                  />
                </clipPath>
              )
            )}
          </defs>
          <g>
            {columns.map((column, index) => (
              <g
                key={`${uniqueId}-bar-${column.point.timestamp}`}
                clipPath={`url(#${uniqueId}-column-${index})`}
              >
                {column.segments.map((segment) => (
                  <rect
                    key={segment.layer.id}
                    x={column.x}
                    y={segment.y}
                    width={barWidth}
                    height={segment.height + 0.5}
                    fill={segment.layer.color}
                    className='transition-opacity duration-150 motion-reduce:transition-none'
                    opacity={segmentOpacity(segment.layer.id, index)}
                  />
                ))}
              </g>
            ))}
          </g>

          {tickIndices.map((index) => {
            const timestamp = buckets[index]?.timestamp
            if (!timestamp) return null
            const date = new Date(timestamp)
            return (
              <text
                key={`${uniqueId}-x-axis-${index}`}
                x={padding.left + slot * index + slot / 2}
                y={height - padding.bottom + 14}
                fontSize={CHART_TICK_FONT_SIZE}
                textAnchor='middle'
                fill={CHART_TICK_FILL}
              >
                {Number.isNaN(date.getTime())
                  ? ''
                  : formatTimeTick(date, spanMs, timeZone, xAxisFormat)}
              </text>
            )
          })}
        </svg>

        {hoverIndex !== null &&
          columns[hoverIndex] &&
          (() => {
            const column = columns[hoverIndex]
            /** A calendar bucket has no meaningful time of day. */
            const date =
              xAxisFormat === 'date'
                ? formatChartDate(column.point.timestamp, timeZone)
                : formatChartTimestamp(column.point.timestamp, timeZone)
            /** Top of the stack first, matching the order the eye reads the column in. */
            const rows = isStacked
              ? [...column.segments].reverse().map((segment) => ({
                  id: segment.layer.id,
                  color: segment.layer.color,
                  label: segment.layer.label,
                  value: formatBarValue(segment.layer.data[hoverIndex]?.value, unit, {
                    exact: true,
                  }),
                }))
              : [
                  {
                    id: 'value',
                    color: layers[0]?.color ?? 'currentColor',
                    label: undefined,
                    value: formatBarValue(column.point.value, unit, { exact: true }),
                  },
                ]
            const total = isStacked
              ? formatBarValue(totals[hoverIndex], unit, { exact: true })
              : null
            const longestRow = Math.max(
              ...rows.map((row) => `${row.label ?? ''} ${row.value}`.length),
              total ? `Total ${total}`.length : 0
            )
            const { left, top } = positionChartTooltip({
              anchorX: hoverPos?.x ?? column.x,
              anchorY: hoverPos?.y ?? column.top,
              width,
              height,
              tooltipMaxWidth: estimateTooltipWidth(longestRow),
              tooltipHeight: estimateTooltipHeight(rows.length + (total ? 1 : 0), Boolean(date)),
              padding,
            })
            return (
              <ChartTooltip left={left} top={top} date={date || undefined}>
                {rows.map((row) => (
                  <ChartTooltipRow
                    key={row.id}
                    color={row.color}
                    label={row.label}
                    value={row.value}
                  />
                ))}
                {total && <ChartTooltipRow color='transparent' label='Total' value={total} />}
              </ChartTooltip>
            )
          })()}
      </div>
    </div>
  )
}

export const BarChart = memo(BarChartComponent)
