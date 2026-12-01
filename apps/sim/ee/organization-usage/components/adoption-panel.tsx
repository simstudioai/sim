'use client'

import {
  Avatar,
  BarChart,
  ChartFrame,
  Chip,
  ChipDropdown,
  cn,
  DashboardMetric,
  OverflowText,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import {
  ADOPTION_MAX_PAGE,
  ADOPTION_SURFACES,
  type AdoptionBreakdownDimension,
  type AdoptionMemberSort,
  type OrganizationAdoptionBreakdown,
  type OrganizationAdoptionMembers,
} from '@/lib/api/contracts/organization-adoption'
import { formatDateShort } from '@/lib/core/utils/date-display'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { formatFailureRate } from '@/ee/organization-usage/components/activity-summary'
import {
  ADOPTION_SURFACE_LABELS,
  USAGE_CHAT_COLOR,
  USAGE_PALETTE_CLASS,
} from '@/ee/organization-usage/constants'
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

const MCP_AUTH_LABELS: Record<string, string> = {
  personal_api_key: 'Personal API key',
  workspace_api_key: 'Workspace API key',
}

function breakdownLabel(dimension: AdoptionBreakdownDimension, label: string): string {
  if (!label) return UNLABELED[dimension]
  return dimension === 'mcp_client' ? (MCP_AUTH_LABELS[label] ?? label) : label
}

function count(value: number | undefined): string | undefined {
  return value?.toLocaleString()
}

interface AdoptionPanelProps {
  organizationId: string
}

export function AdoptionPanel({ organizationId }: AdoptionPanelProps) {
  const { window, adoptionSort, adoptionPage, adoptionDimension, setState } = useUsageWindow()
  const summary = useOrganizationAdoptionSummary(organizationId, window)
  const members = useOrganizationAdoptionMembers(organizationId, window, adoptionSort, adoptionPage)
  const breakdown = useOrganizationAdoptionBreakdown(organizationId, window, adoptionDimension)

  const data = summary.data
  const metrics = [
    { label: 'Active today', value: count(data?.activeMembers.day) },
    { label: 'Active, 7 days', value: count(data?.activeMembers.week) },
    { label: 'Active, 28 days', value: count(data?.activeMembers.month) },
    {
      label: 'Coverage',
      value: data ? formatFailureRate(data.coverage) : undefined,
      description: 'Members active in this period, as a share of all members.',
    },
    {
      label: 'Stickiness',
      value: data ? formatFailureRate(data.stickiness) : undefined,
      description: 'Average daily active members, as a share of members active in this period.',
    },
  ]
  const series = data?.series.map((point) => ({
    timestamp: point.timestamp,
    value: point.activeMembers,
  }))

  return (
    <>
      <SettingsSection label='Adoption'>
        <div className={cn('flex flex-col gap-5', USAGE_PALETTE_CLASS)}>
          <div className='grid grid-cols-[repeat(auto-fit,minmax(min(120px,100%),1fr))] gap-4'>
            {metrics.map((metric) => (
              <DashboardMetric
                key={metric.label}
                {...metric}
                value={summary.isError ? '—' : (metric.value ?? '—')}
                loading={summary.isPending}
              />
            ))}
          </div>
          <ChartFrame
            title='Daily active members'
            description='Days are UTC.'
            height={CHART_HEIGHT}
            loading={summary.isPending}
            error={summary.isError ? "Couldn't load adoption." : undefined}
            onRetry={() => void summary.refetch()}
          >
            <BarChart
              label=''
              xAxisFormat='date'
              height={CHART_HEIGHT}
              data={series ?? []}
              color={USAGE_CHAT_COLOR}
            />
          </ChartFrame>
          {data && (
            <div className='-mx-2'>
              <Table variant='list'>
                <TableHeader>
                  <TableRow>
                    <TableHead scope='col'>Surface</TableHead>
                    <TableHead scope='col' className='whitespace-nowrap text-right'>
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

      <SettingsSection label='Members'>
        <div className='flex flex-col gap-3'>
          <ChipDropdown
            matchTriggerWidth={false}
            className='max-w-full self-start'
            options={MEMBER_SORTS}
            value={adoptionSort}
            onChange={(value) =>
              void setState({ adoptionSort: value as AdoptionMemberSort, adoptionPage: 0 })
            }
            aria-label='Sort members by'
          />
          {members.isError ? (
            <SettingsEmptyState variant='inline'>
              Couldn't load members. <Chip onClick={() => void members.refetch()}>Retry</Chip>
            </SettingsEmptyState>
          ) : !members.data ? (
            <SettingsEmptyState variant='inline'>Loading members…</SettingsEmptyState>
          ) : (
            <AdoptionMembersTable rows={members.data.rows} />
          )}
          {(adoptionPage > 0 || members.data?.hasMore) && (
            <div className='flex shrink-0 items-center gap-1'>
              <Chip
                disabled={adoptionPage === 0 || members.isFetching}
                onClick={() => void setState({ adoptionPage: adoptionPage - 1 })}
              >
                Previous
              </Chip>
              <span
                className='text-[var(--text-muted)] text-caption tabular-nums'
                aria-live='polite'
              >
                {adoptionPage + 1}
              </span>
              <Chip
                disabled={
                  !members.data?.hasMore || members.isFetching || adoptionPage >= ADOPTION_MAX_PAGE
                }
                onClick={() => void setState({ adoptionPage: adoptionPage + 1 })}
              >
                Next
              </Chip>
            </div>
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
            onChange={(value) =>
              void setState({ adoptionDimension: value as AdoptionBreakdownDimension })
            }
            aria-label='Break adoption down by'
          />
          {breakdown.isError ? (
            <SettingsEmptyState variant='inline'>
              Couldn't load the breakdown.{' '}
              <Chip onClick={() => void breakdown.refetch()}>Retry</Chip>
            </SettingsEmptyState>
          ) : !breakdown.data ? (
            <SettingsEmptyState variant='inline'>Loading breakdown…</SettingsEmptyState>
          ) : breakdown.data.rows.length === 0 ? (
            <SettingsEmptyState variant='inline'>No activity in this period.</SettingsEmptyState>
          ) : (
            <AdoptionBreakdownTable rows={breakdown.data.rows} dimension={adoptionDimension} />
          )}
        </div>
      </SettingsSection>
    </>
  )
}

function AdoptionMembersTable({ rows }: { rows: OrganizationAdoptionMembers['rows'] }) {
  return (
    <div className='-mx-2 overflow-x-auto'>
      <Table variant='list'>
        <TableHeader>
          <TableRow>
            <TableHead scope='col'>Member</TableHead>
            <TableHead scope='col'>Department</TableHead>
            <TableHead scope='col' className='whitespace-nowrap text-right'>
              Days active
            </TableHead>
            {ADOPTION_SURFACES.map((surface) => (
              <TableHead key={surface} scope='col' className='whitespace-nowrap text-right'>
                {ADOPTION_SURFACE_LABELS[surface]}
              </TableHead>
            ))}
            <TableHead scope='col' className='whitespace-nowrap text-right'>
              Last active
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.userId}>
              <TableCell className='max-w-[220px]'>
                <div className='flex min-w-0 items-center gap-2.5'>
                  <Avatar size='xs' name={row.name} src={row.image} aria-hidden />
                  <div className='flex min-w-0 flex-col'>
                    <OverflowText label={row.name} className='text-[var(--text-body)] text-sm' />
                    <OverflowText
                      label={row.email}
                      className='text-[var(--text-muted)] text-caption'
                    />
                  </div>
                </div>
              </TableCell>
              <TableCell className='max-w-[160px]'>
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
              <TableCell className='whitespace-nowrap text-right tabular-nums'>
                {row.lastActiveAt ? formatDateShort(row.lastActiveAt.slice(0, 10)) : '—'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function AdoptionBreakdownTable({
  rows,
  dimension,
}: {
  rows: OrganizationAdoptionBreakdown['rows']
  dimension: AdoptionBreakdownDimension
}) {
  const labels = BREAKDOWN_LABELS[dimension]
  const isMcp = dimension !== 'department'
  return (
    <div className='-mx-2'>
      <Table variant='list'>
        <TableHeader>
          <TableRow>
            <TableHead scope='col'>{labels.row}</TableHead>
            <TableHead scope='col' className='whitespace-nowrap text-right'>
              Active members
            </TableHead>
            <TableHead scope='col' className='text-right'>
              {labels.total}
            </TableHead>
            {isMcp && (
              <TableHead scope='col' className='whitespace-nowrap text-right'>
                Error rate
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell className='max-w-[260px]'>
                <OverflowText
                  label={breakdownLabel(dimension, row.label)}
                  className='text-[var(--text-body)] text-sm'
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
                  {formatFailureRate(row.total ? (row.failed ?? 0) / row.total : null)}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
