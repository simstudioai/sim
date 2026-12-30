export const CHART_PADDING = { top: 16, right: 28, bottom: 26, left: 26 } as const

export type ChartPadding = { top: number; right: number; bottom: number; left: number }

export const CHART_DEFAULT_HEIGHT = 166

/** Minimum width before axis labels collide; narrower containers scroll horizontally. */
export const CHART_MIN_WIDTH = 280

export const CHART_TICK_FILL = 'var(--text-tertiary)'
/** Axis labels at 11px, the `text-xs` size. */
export const CHART_TICK_FONT_SIZE = 11
export const CHART_GRID_FRACTIONS = [0.25, 0.5, 0.75] as const

/** Punctuation and whitespace, which sit near half the width of a digit or letter. */
const NARROW_GLYPH = /[.,:\s]/

/** Gap between a y-axis tick label's right edge and the axis rule. */
export const CHART_AXIS_LABEL_GAP = 8

/** Quantize gutters so comparable charts keep aligned plot origins. */
const CHART_AXIS_GUTTER_STEP = 8

/** Estimate SVG label width before layout, allowing extra space to prevent clipping. */
function estimateAxisLabelWidth(text: string): number {
  let width = 0
  for (const character of text) {
    width += NARROW_GLYPH.test(character) ? 0.3 : 0.58
  }
  return width * CHART_TICK_FONT_SIZE
}

/** Expand the shared left gutter to accommodate the chart’s y-axis labels. */
export function resolveChartPadding(yAxisLabels: readonly string[]): ChartPadding {
  const widest = yAxisLabels.reduce((max, label) => Math.max(max, estimateAxisLabelWidth(label)), 0)
  const required = Math.max(CHART_PADDING.left, widest + CHART_AXIS_LABEL_GAP)
  return {
    ...CHART_PADDING,
    left: Math.ceil(required / CHART_AXIS_GUTTER_STEP) * CHART_AXIS_GUTTER_STEP,
  }
}

/** Round a nonnegative scale (bar or line) to readable intervals, leaving headroom above its peak. */
export function resolveScaleTicks(peak: number): number[] {
  if (!Number.isFinite(peak) || peak <= 0) return [0, 1, 2, 3, 4]
  const ceiling = peak * 1.08
  const roughStep = ceiling / 4
  const magnitude = 10 ** Math.floor(Math.log10(roughStep))
  const multiple = [1, 2, 5, 10].find((candidate) => candidate * magnitude >= roughStep) ?? 10
  const step = Math.max(peak >= 1 ? 1 : 0, multiple * magnitude)
  if (!Number.isFinite(ceiling) || !Number.isFinite(step) || step <= 0) return [0, peak]
  const intervals = Math.ceil(ceiling / step)
  const ticks = Array.from({ length: intervals + 1 }, (_, index) =>
    Number((index * step).toPrecision(12))
  )
  return ticks.every(Number.isFinite) ? ticks : [0, peak]
}

/** Vertical clamp for plotted geometry, keeping strokes off the axis rules. */
export function chartPlotBand(height: number): { yMin: number; yMax: number } {
  const chartHeight = height - CHART_PADDING.top - CHART_PADDING.bottom
  return { yMin: CHART_PADDING.top + 3, yMax: CHART_PADDING.top + chartHeight - 3 }
}

/**
 * Point indices to label, budgeting ~64px per tick: every `step`-th point from the
 * first, so the gaps between labels are equal rather than alternating as rounding
 * would leave them, and always the latest point. The latest is appended when it is
 * more than half a step past the last stepped label, and otherwise takes that
 * label's place, so no two labels crowd.
 */
export function resolveTimeTickIndices(pointCount: number, usableWidth: number): number[] {
  const approxLabelWidth = 64
  const desired = Math.min(8, Math.max(3, Math.floor(usableWidth / approxLabelWidth)))
  const step = Math.max(1, Math.ceil((pointCount - 1) / (desired - 1)))
  const indices: number[] = []
  for (let index = 0; index < pointCount; index += step) indices.push(index)
  const latest = pointCount - 1
  const lastStepped = indices[indices.length - 1]
  if (lastStepped === undefined || lastStepped === latest) return indices
  if ((latest - lastStepped) * 2 > step) indices.push(latest)
  else indices[indices.length - 1] = latest
  return indices
}

/**
 * Tick label whose precision follows the window: clock time within a day and a half,
 * calendar day within a quarter, month beyond that.
 */
export function formatTimeTick(
  date: Date,
  spanMs: number,
  timeZone?: string,
  format: 'auto' | 'date' = 'auto'
): string {
  if (format === 'date')
    return date.toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric' })
  if (spanMs <= 36 * 60 * 60 * 1000) {
    return date.toLocaleTimeString('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  }
  if (spanMs <= 90 * 24 * 60 * 60 * 1000) {
    return date.toLocaleString('en-US', { timeZone, month: 'short', day: 'numeric' })
  }
  return date.toLocaleString('en-US', { timeZone, month: 'short', year: 'numeric' })
}

/** Milliseconds between the first and last timestamp, or 0 for a degenerate series. */
export function resolveSpanMs(points: ReadonlyArray<{ timestamp: string }>): number {
  if (points.length < 2) return 0
  const first = new Date(points[0].timestamp).getTime()
  const last = new Date(points[points.length - 1].timestamp).getTime()
  if (Number.isNaN(first) || Number.isNaN(last)) return 0
  return Math.abs(last - first)
}
