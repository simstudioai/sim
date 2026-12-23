'use client'

import {
  cn,
  DashboardMetric,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import { EChartsView } from '@/components/charts/echarts-view'
import { TimeSeriesChart } from '@/components/charts/time-series-chart'
import { useDashboardInteractions } from '@/components/dashboards/dashboard-interactions'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui/loading-status'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { QueryTableAnalyticsResponse } from '@/lib/api/contracts/table-analytics'
import type { ChartAnnotations, ChartHighlight } from '@/lib/charts/annotations'
import { buildChartRenderOption, horizontalBarChartHeight } from '@/lib/charts/option'
import { isTimeSeriesOption } from '@/lib/charts/spec'
import {
  type DashboardDataBlock,
  dashboardSelection,
  type DashboardSource,
  resolveDashboardSource,
} from '@/lib/dashboards/spec'
import {
  dashboardTimeLabel,
  type DashboardTimeRange,
  relativeDashboardRange,
} from '@/lib/dashboards/time'
import { useTableAnalytics } from '@/hooks/queries/table-analytics'

interface DashboardPanelProps {
  block: DashboardDataBlock
  defaults?: DashboardSource
  workspaceId: string
  range: DashboardTimeRange
  now: number
  /** Inside a markdown document, where headings belong to the document outline. */
  embedded?: boolean
  /** Drawn on time-series charts only. */
  highlights?: ChartHighlight[]
}

function displayValue(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return typeof value === 'number'
    ? value.toLocaleString(undefined, { maximumFractionDigits: 2 })
    : String(value)
}

interface ResultsTableProps {
  data: QueryTableAnalyticsResponse
  timeField: string
  timeZone: string
}
function ResultsTable({ data, timeField, timeZone }: ResultsTableProps) {
  return (
    <div className='max-h-100 overflow-auto'>
      <Table>
        <TableHeader>
          <TableRow>
            {data.columns.map((column) => (
              <TableHead key={column}>{data.columnLabels[column]}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.rows.map((row, index) => (
            <TableRow key={index}>
              {data.columns.map((column) => (
                <TableCell
                  key={column}
                  className='max-w-105 align-top break-words whitespace-pre-wrap'
                >
                  {typeof row[column] === 'string' &&
                  [timeField, 'createdAt', 'updatedAt'].includes(column)
                    ? dashboardTimeLabel(row[column], timeZone)
                    : displayValue(row[column])}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

export function DashboardPanel({
  block,
  defaults,
  workspaceId,
  range,
  now,
  embedded = false,
  highlights,
}: DashboardPanelProps) {
  const interactions = useDashboardInteractions()
  const source = resolveDashboardSource(defaults, block.source)
  const panelRange = source.range ? relativeDashboardRange(source.range, now) : range
  const timeSeries = 'chart' in block && isTimeSeriesOption(block.option)
  const query = useTableAnalytics({
    tableId: source.tableId,
    body: {
      workspaceId,
      query: {
        ...dashboardSelection(source),
        ...panelRange,
      },
    },
    refreshedAt: now,
  })
  const title = 'stat' in block ? block.stat : 'chart' in block ? block.chart : block.table
  const data = isBlockingQueryError(query) ? undefined : query.data
  const metric = data?.rows[0]?.[data.columns[0]]
  const metricOperation = source.aggregate && Object.values(source.aggregate)[0]?.op
  const option =
    'chart' in block && data
      ? buildChartRenderOption({
          option: { useUTC: true, ...block.option },
          rows: data.rows,
        })
      : null
  const annotations: ChartAnnotations | undefined =
    'chart' in block && ((timeSeries && highlights) || block.thresholds)
      ? { highlights: timeSeries ? highlights : undefined, thresholds: block.thresholds }
      : undefined
  const barChartHeight =
    'chart' in block ? horizontalBarChartHeight(block.option, data?.rows.length ?? 10) : null
  const times =
    timeSeries && data
      ? data.rows
          .map((row) => row[source.timeField ?? 'createdAt'])
          .filter((value): value is string => typeof value === 'string')
          .map(Date.parse)
          .filter(Number.isFinite)
      : []
  return (
    <section aria-label={title} aria-busy={query.isFetching} className='relative h-full min-w-0'>
      {query.isFetching && !query.isPending && !query.isError && (
        <span role='status' className='sr-only'>
          Updating…
        </span>
      )}
      {'stat' in block ? (
        <DashboardMetric
          size='large'
          animated
          maximumFractionDigits={
            metricOperation === 'count' || metricOperation === 'countDistinct' ? 0 : 2
          }
          label={title}
          value={
            query.isError
              ? 'Unavailable'
              : typeof metric === 'number'
                ? metric
                : displayValue(metric)
          }
          unit={!query.isError && metric != null ? block.unit : undefined}
          loading={query.isPending}
        />
      ) : embedded ? (
        <p
          className={cn(
            'text-sm font-medium text-[var(--text-primary)]',
            timeSeries ? 'mb-2' : 'mb-3'
          )}
        >
          {title}
        </p>
      ) : (
        <h2
          className={cn(
            'text-lg leading-tight font-medium tracking-title text-[var(--text-primary)]',
            timeSeries ? 'mb-3' : 'mb-5'
          )}
        >
          {title}
        </h2>
      )}
      {source.range && (
        <p className='mt-1 mb-2 text-caption text-[var(--text-muted)]'>Last {source.range}</p>
      )}
      <div
        className={cn(
          !('stat' in block) &&
            ('chart' in block
              ? timeSeries
                ? 'relative h-70'
                : barChartHeight !== null
                  ? 'relative'
                  : 'relative h-60'
              : 'relative grid min-h-30')
        )}
        style={!timeSeries && barChartHeight !== null ? { height: barChartHeight } : undefined}
      >
        {query.isError && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(query.error, "Couldn't load this chart")}
            isRetrying={query.isFetching}
            onRetry={() => void query.refetch()}
            inline
          />
        )}
        {query.isPending
          ? !('stat' in block) && (
              <div className='grid h-full place-items-center'>
                <LoadingStatus>Loading data…</LoadingStatus>
              </div>
            )
          : data &&
            !('stat' in block) &&
            ('chart' in block ? (
              <>
                {timeSeries ? (
                  <TimeSeriesChart
                    {...interactions}
                    label={title}
                    option={option!}
                    annotations={annotations}
                    range={data.queryRange}
                    columnLabels={data.columnLabels}
                    firstTime={times.length ? Math.min(...times) : null}
                    onZoom={!source.range && !query.isFetching ? interactions.onZoom : undefined}
                  />
                ) : (
                  <EChartsView
                    label={title}
                    className={barChartHeight !== null ? 'h-full' : 'h-60'}
                    option={option!}
                    annotations={annotations}
                  />
                )}
                {data.rows.length === 0 && (
                  <p className='absolute inset-0 grid place-items-center bg-[var(--bg)] text-caption text-[var(--text-muted)]'>
                    No data in this time range
                  </p>
                )}
              </>
            ) : data.rows.length === 0 ? (
              <p className='grid h-full place-items-center text-caption text-[var(--text-muted)]'>
                No data in this time range
              </p>
            ) : (
              <ResultsTable
                data={data}
                timeField={source.timeField ?? 'createdAt'}
                timeZone={interactions.timeZone}
              />
            ))}
      </div>
      {!('stat' in block) && (
        <div className='mt-2 min-h-4'>
          {data?.truncated && !query.isError && (
            <p className='text-caption text-[var(--text-muted)]'>
              Showing the first {data.rows.length} {source.aggregate ? 'groups' : 'rows'}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
