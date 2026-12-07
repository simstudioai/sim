'use client'

import { type ReactNode, useRef, useState } from 'react'
import { StackPlot, TrendPlot } from '#emcn/catalog/plots'
import styles from '#emcn/components/chart/charts.module.css'
import { chartTick } from '#emcn/components/chart/format'
import { ChartTooltip } from '#emcn/components/chart/tooltip'
import { usePlotInspection } from '#emcn/components/chart/use-plot-inspection'
import { ScrollArea } from '#emcn/components/scroll-area/scroll-area'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'
import { Tooltip } from '#emcn/components/tooltip/tooltip'

interface ChartFrameProps {
  title: string
  control?: ReactNode
  children: ReactNode
}

function ChartFrame({ title, control, children }: ChartFrameProps) {
  return (
    <section aria-label={title} className={styles.chart}>
      <header className={styles.header}>
        <h2 data-type='T043'>{title}</h2>
        {control && <span className={styles.control}>{control}</span>}
      </header>
      {children}
    </section>
  )
}

interface Point {
  label: string
  value: number
}
interface Bar {
  label: string
  values: readonly number[]
}

/** Past this many columns a label per column no longer fits, so the axis marks its span instead. */
const BAND_TICK_LIMIT = 12

interface SeriesFrameProps extends Omit<ChartFrameProps, 'children'> {
  labels: string[]
  maximum: number
  band?: boolean
  render: (active: number | undefined) => ReactNode
  detail: (index: number) => readonly { label: string; value: number }[]
  legend?: ReactNode
}

function SeriesFrame({
  title,
  control,
  labels,
  maximum,
  band,
  render,
  detail,
  legend,
}: SeriesFrameProps) {
  const tickEdges = useScrollEdges<HTMLLIElement>('horizontal')
  const inspection = usePlotInspection(labels.length, { band })
  const { active, tooltipId } = inspection
  const bandTicks = band && labels.length <= BAND_TICK_LIMIT
  const ticks = bandTicks
    ? labels
    : labels.filter(
        (_, i) => i === 0 || i === Math.floor((labels.length - 1) / 2) || i === labels.length - 1
      )
  return (
    <ChartFrame title={title} control={control}>
      <div className={styles.coordinates}>
        <div className={styles.scale} aria-hidden='true' data-type='T052'>
          {[maximum, maximum / 2, 0].map((n, i) => (
            <span key={i}>{labels.length ? chartTick(n) : ''}</span>
          ))}
        </div>
        <div
          className={styles.canvas}
          role='group'
          aria-label={`${title} data`}
          aria-describedby={active === undefined ? undefined : tooltipId}
          tabIndex={labels.length ? 0 : undefined}
          onKeyDown={inspection.onKeyDown}
          onFocus={inspection.onFocus}
          onBlur={inspection.onBlur}
          onPointerLeave={inspection.onPointerLeave}
          onPointerMove={inspection.onPointerMove}
        >
          {render(active)}
          {active !== undefined && (
            <div ref={inspection.tooltipAnchor} className={styles.tooltip}>
              <ChartTooltip id={tooltipId} heading={labels[active]} entries={detail(active)} />
            </div>
          )}
        </div>
        <ul
          className={styles.ticks}
          aria-label='Chart periods'
          data-band={bandTicks || undefined}
          data-type='T052'
        >
          {ticks.map((tick, i) => (
            <li ref={tickEdges} key={i} title={tick}>
              {tick}
            </li>
          ))}
        </ul>
      </div>
      {legend}
    </ChartFrame>
  )
}

interface TrendChartProps extends Omit<ChartFrameProps, 'children'> {
  points: readonly Point[]
  maximum?: number
}

export function TrendChart({ title, control, points, maximum = 0 }: TrendChartProps) {
  const data = points.filter((point) => Number.isFinite(point.value) && point.value >= 0)
  const values = data.map((point) => point.value)
  const peak = values.reduce((a, b) => Math.max(a, b), Math.max(1, maximum || 0))
  return (
    <SeriesFrame
      title={title}
      control={control}
      labels={data.map((p) => p.label)}
      maximum={peak}
      detail={(i) => [{ label: title, value: values[i] }]}
      render={(active) => (
        <TrendPlot label={title} values={values} maximum={peak} active={active} />
      )}
    />
  )
}

interface BarChartProps extends Omit<ChartFrameProps, 'children'> {
  bars: readonly Bar[]
  /** Layer names, bottom-up, up to four: one per plot color. A series keeps its color by position. */
  series: readonly string[]
  maximum?: number
  /** Leave a layer with no values out of the legend and the tooltip. */
  hideEmptySeries?: boolean
  /** A figure beside a layer's legend entry, keyed by its name. */
  seriesTotals?: Readonly<Record<string, string>>
}

export function BarChart({
  title,
  control,
  bars,
  series,
  maximum = 0,
  hideEmptySeries,
  seriesTotals,
}: BarChartProps) {
  const data = bars.filter((bar) => bar.values.every((n) => Number.isFinite(n) && n >= 0))
  const values = data.map((bar) => bar.values)
  const peak = values.reduce(
    (n, layers) =>
      Math.max(
        n,
        layers.reduce((sum, value) => sum + value, 0)
      ),
    Math.max(1, maximum || 0)
  )
  const legend = series
    .map((label, layer) => ({ label, layer }))
    .filter(({ layer }) => !hideEmptySeries || values.some((row) => row[layer] > 0))
  const [hovered, setHovered] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  if (selected !== null && !legend.some((item) => item.label === selected)) setSelected(null)
  if (hovered !== null && !legend.some((item) => item.label === hovered)) setHovered(null)
  const highlighted = legend.find((item) => item.label === (hovered ?? selected))?.layer
  return (
    <SeriesFrame
      title={title}
      control={control}
      labels={data.map((b) => b.label)}
      maximum={peak}
      band
      detail={(i) =>
        series
          .map((label, j) => ({ label, value: values[i][j] }))
          .filter((entry) => !hideEmptySeries || entry.value > 0)
      }
      legend={
        <ul className={styles.series} aria-label='Bar series'>
          {legend.map(({ label, layer }) => (
            <li
              key={label}
              data-dimmed={(highlighted !== undefined && highlighted !== layer) || undefined}
            >
              <button
                type='button'
                data-type='T052'
                aria-label={`Highlight ${label}`}
                aria-pressed={selected === label}
                onPointerEnter={() => setHovered(label)}
                onPointerLeave={() => setHovered(null)}
                onFocus={() => setHovered(label)}
                onBlur={() => setHovered(null)}
                onClick={() => setSelected(selected === label ? null : label)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setHovered(null)
                    setSelected(null)
                  }
                }}
              >
                <i className={styles.swatch} data-bar={layer} />
                {label}
                {seriesTotals?.[label] && (
                  <span className={styles.seriesTotal}>{seriesTotals[label]}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      }
      render={() => (
        <StackPlot label={title} values={values} maximum={peak} highlighted={highlighted} />
      )}
    />
  )
}

interface HeatmapCell {
  key: string
  /** The day's reading, such as "12 credits on Monday, March 3", for its tooltip and for assistive technology. */
  label: string
  /** Its intensity, 0 for none to 4 for the busiest days. */
  level: number
}

interface HeatmapChartProps extends Omit<ChartFrameProps, 'children'> {
  /** Consecutive days, oldest first, laid out in week columns from Monday. */
  cells: readonly HeatmapCell[]
  /** The first day's weekday, Monday 0, so it lands on its row. */
  offset: number
  /** Each month's name above the week column it starts in. */
  months: readonly { column: number; label: string }[]
  /** Read under the grid while no day is pinned, such as the period's total. */
  summary: string
}

const HEAT_LEVELS = [0, 1, 2, 3, 4] as const
const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'] as const
const DAY_STEPS: Record<string, number> = {
  ArrowLeft: -7,
  ArrowRight: 7,
  ArrowUp: -1,
  ArrowDown: 1,
}

/**
 * Days as a calendar of week columns, each shaded by its level in the first plot color. A day's
 * reading shows on hover and focus; a click pins it under the grid, and arrow keys move a week or a
 * day at a time. A grid wider than its column scrolls, opening at the latest week.
 */
export function HeatmapChart({
  title,
  control,
  cells,
  offset,
  months,
  summary,
}: HeatmapChartProps) {
  const grid = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const pinnedCell = cells.find((cell) => cell.key === pinned)
  const weeks = Math.ceil((offset + cells.length) / 7)
  const monthAt = new Map(months.map((month) => [month.column, month.label]))
  return (
    <ChartFrame title={title} control={control}>
      <ScrollArea label={`${title} by day`} axis='horizontal' startAtEnd>
        <div className={styles.heatmap}>
          <div className={styles.heatMonths} aria-hidden='true' data-type='T052'>
            {Array.from({ length: weeks }, (_, column) => (
              <span key={column}>{monthAt.get(column)}</span>
            ))}
          </div>
          <div className={styles.heatWeekdays} aria-hidden='true' data-type='T052'>
            {WEEKDAYS.map((label, index) => (
              <span key={index}>{label}</span>
            ))}
          </div>
          <div
            ref={grid}
            className={styles.heatGrid}
            role='group'
            aria-label={`${title}. Use arrow keys to move between days, Home for the first day, or End for the last.`}
          >
            {Array.from({ length: offset }, (_, index) => (
              <span key={`blank-${index}`} aria-hidden='true' />
            ))}
            {cells.map((cell, index) => (
              <Tooltip key={cell.key} label={cell.label}>
                <button
                  type='button'
                  className={styles.heatDay}
                  data-level={cell.level}
                  data-day={index}
                  aria-label={cell.label}
                  aria-pressed={cell.key === pinned}
                  tabIndex={index === (focused ?? cells.length - 1) ? 0 : -1}
                  onClick={() => setPinned((current) => (current === cell.key ? null : cell.key))}
                  onFocus={() => setFocused(index)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && pinned) {
                      event.preventDefault()
                      setPinned(null)
                      return
                    }
                    const step = DAY_STEPS[event.key]
                    const next =
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? cells.length - 1
                          : step === undefined
                            ? null
                            : Math.max(0, Math.min(cells.length - 1, index + step))
                    if (next === null) return
                    event.preventDefault()
                    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus()
                  }}
                />
              </Tooltip>
            ))}
          </div>
        </div>
      </ScrollArea>
      <div className={styles.heatFooter} data-type='T052'>
        <span aria-live='polite'>{pinnedCell ? pinnedCell.label : summary}</span>
        <span className={styles.heatLegend} role='img' aria-label='Shading: less to more'>
          Less
          {HEAT_LEVELS.map((level) => (
            <i key={level} className={styles.heatSwatch} data-level={level} />
          ))}
          More
        </span>
      </div>
    </ChartFrame>
  )
}
