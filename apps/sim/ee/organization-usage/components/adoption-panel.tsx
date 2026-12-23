'use client'

import { useState } from 'react'
import {
  activityListClass,
  Avatar,
  BarChart,
  ChartFrame,
  ChipDropdown,
  cn,
  DashboardMetric,
  EmptyLine,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeXClass,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useScrollEdges,
} from '@sim/emcn'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import {
  ADOPTION_MAX_PAGE,
  ADOPTION_SURFACE_LABELS,
  ADOPTION_SURFACES,
  type AdoptionBreakdownDimension,
  type OrganizationAdoptionBreakdown,
  type OrganizationAdoptionMembers,
} from '@/lib/api/contracts/organization-adoption'
import { formatDateShort } from '@/lib/core/utils/date-display'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { formatPercent } from '@/ee/organization-usage/components/activity-summary'
import { USAGE_CHAT_COLOR, USAGE_PALETTE_CLASS } from '@/ee/organization-usage/constants'
import { useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import {
  useOrganizationAdoptionBreakdown,
  useOrganizationAdoptionMembers,
  useOrganizationAdoptionSummary,
} from '@/hooks/queries/organization-adoption'

const CHART_HEIGHT = 180

const MEMBER_SORTS = [
  { value: 'days', label: 'Most days active' },
  { value: 'uses', label: 'Most uses' },
  { value: 'recent', label: 'Most recent' },
  { value: 'name', label: 'Name' },
] as const

const DIMENSIONS = [
  { value: 'department', label: 'Departments' },
  { value: 'mcp_tool', label: 'Search MCP tools' },
  { value: 'mcp_client', label: 'Search MCP clients' },
] as const

const BREAKDOWN_LABELS: Record<AdoptionBreakdownDimension, { row: string; total: string }> = {
  department: { row: 'Department', total: 'Members' },
  mcp_tool: { row: 'Tool', total: 'Calls' },
  mcp_client: { row: 'Client', total: 'Calls' },
}

/** Rows with no department, client name, or other key read as this. */
const UNLABELED: Record<AdoptionBreakdownDimension, string> = {
  department: 'No department',
  mcp_tool: 'Unknown tool',
  mcp_client: 'Unnamed client',
}

function breakdownLabel(dimension: AdoptionBreakdownDimension, label: string): string {
  return label || UNLABELED[dimension]
}

function count(value: number | undefined): string | undefined {
  return value?.toLocaleString()
}

interface AdoptionPanelProps {
  organizationId: string
}

export function AdoptionPanel({ organizationId }: AdoptionPanelProps) {
  const { window, adoptionSort, adoptionDimension, setState } = useUsageWindow()
  const summary = useOrganizationAdoptionSummary(organizationId, window)
  const members = useOrganizationAdoptionMembers(organizationId, window, adoptionSort)
  const membersBlocked = isBlockingQueryError(members)
  const membersData = membersBlocked ? undefined : members.data
  const memberRows = membersData?.pages.flatMap((page) => page.rows)
  /** The server stops after its last page, which the CSV export shares. */
  const atMemberCap =
    (membersData?.pages.length ?? 0) > ADOPTION_MAX_PAGE && membersData?.pages.at(-1)?.hasMore
  const breakdown = useOrganizationAdoptionBreakdown(organizationId, window, adoptionDimension)

  const summaryBlocked = isBlockingQueryError(summary)
  const data = summaryBlocked ? undefined : summary.data
  const metrics = [
    {
      label: 'Active, last day',
      value: count(data?.activeMembers.day),
      description: 'Members active on the last day of the period, or today',
    },
    {
      label: 'Active, last 7 days',
      value: count(data?.activeMembers.week),
      description: 'The 7 days ending with the period, or today',
    },
    {
      label: 'Active, last 28 days',
      value: count(data?.activeMembers.month),
      description: 'The 28 days ending with the period, or today',
    },
    {
      label: 'Coverage',
      value: data ? formatPercent(data.coverage) : undefined,
      description: 'Share of all members active in this period',
    },
    {
      label: 'Stickiness',
      value: data ? formatPercent(data.stickiness) : undefined,
      description: 'Average daily active members, as a share of members active in this period',
    },
  ]
  /** Earlier days read as zero until history was recorded, so the chart says where it starts. */
  const historyStartsOn = data?.historyStartsOn
  const periodStartsOn = data?.series[0]?.timestamp.slice(0, 10)
  const chartDescription =
    historyStartsOn && periodStartsOn && periodStartsOn < historyStartsOn
      ? `Days are UTC. Activity history starts on ${formatDateShort(historyStartsOn)}.`
      : 'Days are UTC'
  const series = data?.series.map((point) => ({
    timestamp: point.timestamp,
    value: point.activeMembers,
  }))

  return (
    <>
      {!summary.isLoading && (
        <SettingsSection label='Adoption'>
          <div className={cn('flex flex-col gap-5', USAGE_PALETTE_CLASS)}>
            {summary.error && !summaryBlocked && (
              <SettingsQueryErrorState
                error={summary.error}
                fallback="Couldn't load adoption"
                isRetrying={summary.isFetching}
                onRetry={() => void summary.refetch()}
              />
            )}
            <div className='grid grid-cols-[repeat(auto-fit,minmax(min(100px,100%),1fr))] gap-4'>
              {metrics.map((metric) => (
                <DashboardMetric
                  key={metric.label}
                  {...metric}
                  value={metric.value ?? '—'}
                  loading={summary.isPending}
                />
              ))}
            </div>
            <ChartFrame
              title='Daily active members'
              description={chartDescription}
              height={CHART_HEIGHT}
              loading={summary.isPending}
              error={summaryBlocked ? "Couldn't load adoption" : undefined}
              onRetry={() => void summary.refetch()}
            >
              <BarChart
                label=''
                xAxisFormat='date'
                height={CHART_HEIGHT}
                timeZone='UTC'
                data={series ?? []}
                color={USAGE_CHAT_COLOR}
              />
            </ChartFrame>
            {data && (
              <div className={activityListClass}>
                <Table variant='list'>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope='col'>Surface</TableHead>
                      <TableHead scope='col' className='text-right whitespace-nowrap'>
                        Active members
                      </TableHead>
                      <TableHead scope='col' className='text-right'>
                        Uses
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.surfaces.map((row) => (
                      <TableRow key={row.surface}>
                        <TableCell>{ADOPTION_SURFACE_LABELS[row.surface]}</TableCell>
                        <TableCell className='text-right tabular-nums'>
                          {row.activeMembers.toLocaleString()}
                        </TableCell>
                        <TableCell className='text-right tabular-nums'>
                          {row.uses.toLocaleString()}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        </SettingsSection>
      )}

      <SettingsSection label='Members'>
        <div className='flex flex-col gap-3'>
          <ChipDropdown
            matchTriggerWidth={false}
            className='max-w-full self-start'
            options={MEMBER_SORTS}
            value={adoptionSort}
            onChange={(value) => void setState({ adoptionSort: value })}
            aria-label='Sort members by'
          />
          {members.error && (membersBlocked || !members.isFetchNextPageError) && (
            <SettingsQueryErrorState
              error={members.error}
              fallback="Couldn't load members"
              isRetrying={members.isFetching}
              onRetry={() => void members.refetch()}
            />
          )}
          {!memberRows ? null : memberRows.length === 0 ? (
            <EmptyLine>No active members in this period</EmptyLine>
          ) : (
            <AdoptionMembersTable rows={memberRows} />
          )}
          {!membersBlocked && (
            <SettingsListPagination
              hasNextPage={members.hasNextPage}
              isFetchingNextPage={members.isFetchingNextPage}
              isFetchNextPageError={members.isFetchNextPageError}
              error={members.error}
              fetchNextPage={members.fetchNextPage}
              fallback="Couldn't load more members"
            />
          )}
          {atMemberCap && (
            <span className='text-caption text-[var(--text-muted)]'>
              The list and the CSV export both stop at 10,000 members
            </span>
          )}
        </div>
      </SettingsSection>

      <SettingsSection label='Breakdown'>
        <div className='flex flex-col gap-3'>
          <ChipDropdown
            matchTriggerWidth={false}
            className='max-w-full self-start'
            options={DIMENSIONS}
            value={adoptionDimension}
            onChange={(value) => void setState({ adoptionDimension: value })}
            aria-label='Break adoption down by'
          />
          {breakdown.isError && (
            <SettingsQueryErrorState
              error={breakdown.error}
              fallback="Couldn't load the breakdown"
              isRetrying={breakdown.isFetching}
              onRetry={() => void breakdown.refetch()}
            />
          )}
          {isBlockingQueryError(breakdown) || !breakdown.data ? null : breakdown.data.rows
              .length === 0 ? (
            <EmptyLine>No activity in this period</EmptyLine>
          ) : (
            <>
              <AdoptionBreakdownTable rows={breakdown.data.rows} dimension={adoptionDimension} />
              {breakdown.data.truncated && (
                <span className='text-caption text-[var(--text-muted)]'>
                  Showing the 500 largest groups
                </span>
              )}
            </>
          )}
        </div>
      </SettingsSection>
    </>
  )
}

interface AdoptionMembersTableProps {
  rows: OrganizationAdoptionMembers['rows']
}

function AdoptionMembersTable({ rows }: AdoptionMembersTableProps) {
  /** The table scrolls inside its own wrapper; the fades follow that wrapper. */
  const [table, setTable] = useState<HTMLTableElement | null>(null)
  const edges = useScrollEdges(table?.parentElement ?? null, { axis: 'x' })
  return (
    <div className={cn(activityListClass, scrollFadeXClass)} {...scrollFadeAttributes(edges)}>
      <Table ref={setTable} variant='list'>
        <TableHeader>
          <TableRow>
            <TableHead scope='col'>Member</TableHead>
            <TableHead scope='col'>Department</TableHead>
            <TableHead scope='col' className='text-right whitespace-nowrap'>
              Days active
            </TableHead>
            {ADOPTION_SURFACES.map((surface) => (
              <TableHead key={surface} scope='col' className='text-right whitespace-nowrap'>
                {ADOPTION_SURFACE_LABELS[surface]}
              </TableHead>
            ))}
            <TableHead scope='col' className='text-right whitespace-nowrap'>
              Last active in period
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.userId}>
              <TableCell className='max-w-55'>
                <div className='flex min-w-0 items-center gap-2'>
                  <Avatar size='xs' name={row.name} src={row.image} aria-hidden />
                  <div className='flex min-w-0 flex-col'>
                    <OverflowText label={row.name} className='text-sm text-[var(--text-primary)]' />
                    <OverflowText
                      label={row.email}
                      className='text-caption text-[var(--text-muted)]'
                    />
                  </div>
                </div>
              </TableCell>
              <TableCell className='max-w-40'>
                <OverflowText label={row.department ?? '—'} className='text-sm' />
              </TableCell>
              <TableCell className='text-right tabular-nums'>
                {row.daysActive.toLocaleString()}
              </TableCell>
              {ADOPTION_SURFACES.map((surface) => (
                <TableCell key={surface} className='text-right tabular-nums'>
                  {row.uses[surface].toLocaleString()}
                </TableCell>
              ))}
              <TableCell className='text-right whitespace-nowrap tabular-nums'>
                {row.lastActiveAt ? formatDateShort(row.lastActiveAt.slice(0, 10)) : '—'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

interface AdoptionBreakdownTableProps {
  rows: OrganizationAdoptionBreakdown['rows']
  dimension: AdoptionBreakdownDimension
}

function AdoptionBreakdownTable({ rows, dimension }: AdoptionBreakdownTableProps) {
  const labels = BREAKDOWN_LABELS[dimension]
  const isMcp = dimension !== 'department'
  return (
    <div className={activityListClass}>
      <Table variant='list'>
        <TableHeader>
          <TableRow>
            <TableHead scope='col'>{labels.row}</TableHead>
            <TableHead scope='col' className='text-right whitespace-nowrap'>
              Active members
            </TableHead>
            <TableHead scope='col' className='text-right'>
              {labels.total}
            </TableHead>
            {isMcp && (
              <TableHead scope='col' className='text-right whitespace-nowrap'>
                Error rate
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell className='max-w-65'>
                <OverflowText
                  label={breakdownLabel(dimension, row.label)}
                  className='text-sm text-[var(--text-primary)]'
                />
              </TableCell>
              <TableCell className='text-right tabular-nums'>
                {row.activeMembers.toLocaleString()}
              </TableCell>
              <TableCell className='text-right tabular-nums'>
                {row.total.toLocaleString()}
              </TableCell>
              {isMcp && (
                <TableCell className='text-right tabular-nums'>
                  {formatPercent(row.total ? (row.failed ?? 0) / row.total : null)}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
