'use client'

import {
  ADOPTION_MAX_PAGE,
  ADOPTION_SURFACE_LABELS,
  ADOPTION_SURFACES,
  type AdoptionBreakdownDimension,
  type AdoptionMemberSort,
} from '@/lib/api/contracts/organization-adoption'
import { LOCALE } from '@/app/(product)/_lib/shared/time'
import { dayLabel } from '@/app/(product)/_lib/shared/usage'
import { formatRate } from '@/ee/organization-usage/format'
import {
  useOrganizationAdoptionBreakdown,
  useOrganizationAdoptionMembers,
  useOrganizationAdoptionSummary,
} from '@/hooks/queries/organization-adoption'
import type { OrganizationUsageWindowKey } from '@/hooks/queries/utils/organization-usage-keys'

export const ADOPTION_MEMBER_SORT_OPTIONS = [
  { value: 'days', label: 'Most days active' },
  { value: 'uses', label: 'Most uses' },
  { value: 'recent', label: 'Most recent' },
  { value: 'name', label: 'Name' },
] as const satisfies readonly { value: AdoptionMemberSort; label: string }[]

export const ADOPTION_DIMENSION_OPTIONS = [
  { value: 'department', label: 'Departments' },
  { value: 'mcp_tool', label: 'Search MCP tools' },
  { value: 'mcp_client', label: 'Search MCP clients' },
] as const satisfies readonly { value: AdoptionBreakdownDimension; label: string }[]

/** A row's first column and its count's column, per grouping. */
const BREAKDOWN_LABELS: Record<
  AdoptionBreakdownDimension,
  { row: string; total: string; unlabeled: string }
> = {
  department: { row: 'Department', total: 'Members', unlabeled: 'No department' },
  mcp_tool: { row: 'Tool', total: 'Calls', unlabeled: 'Unknown tool' },
  mcp_client: { row: 'Client', total: 'Calls', unlabeled: 'Unnamed client' },
}

export const ADOPTION_SURFACE_COLUMNS = ADOPTION_SURFACES.map((surface) => ({
  key: surface,
  label: ADOPTION_SURFACE_LABELS[surface],
}))

function count(value: number | undefined): string {
  return value === undefined ? '—' : value.toLocaleString(LOCALE)
}

/** Active members by window and surface, and the daily series, for the Insights period. */
export function useAdoptionSummary(organizationId: string, window: OrganizationUsageWindowKey) {
  const query = useOrganizationAdoptionSummary(organizationId, window)
  const data = query.isError ? undefined : query.data
  /** Earlier days read as zero until history was recorded, so the chart says where it starts. */
  const historyStartsOn = data?.historyStartsOn
  const periodStartsOn = data?.series[0]?.timestamp.slice(0, 10)
  return {
    pending: query.isPending,
    failed: query.isError,
    retry: () => void query.refetch(),
    metrics: [
      {
        label: 'Active, last day',
        value: count(data?.activeMembers.day),
        description: 'Members active on the last day of the period, or today.',
      },
      {
        label: 'Active, last 7 days',
        value: count(data?.activeMembers.week),
        description: 'The 7 days ending with the period, or today.',
      },
      {
        label: 'Active, last 28 days',
        value: count(data?.activeMembers.month),
        description: 'The 28 days ending with the period, or today.',
      },
      {
        label: 'Coverage',
        value: formatRate(data?.coverage ?? null),
        description: 'Share of all members active in this period.',
      },
      {
        label: 'Stickiness',
        value: formatRate(data?.stickiness ?? null),
        description: 'Average daily active members, as a share of members active in this period.',
      },
    ],
    points: (data?.series ?? []).map((point) => ({
      label: dayLabel(point.timestamp),
      value: point.activeMembers,
    })),
    chartNote:
      historyStartsOn && periodStartsOn && periodStartsOn < historyStartsOn
        ? `Days are UTC. Activity history starts on ${dayLabel(historyStartsOn)}.`
        : 'Days are UTC.',
    surfaces: (data?.surfaces ?? []).map((row) => ({
      id: row.surface,
      values: {
        surface: ADOPTION_SURFACE_LABELS[row.surface],
        activeMembers: row.activeMembers,
        uses: row.uses,
      },
    })),
  }
}

/** One page of members with their use of each surface in the period. */
export function useAdoptionMembers(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  sort: AdoptionMemberSort,
  page: number
) {
  const query = useOrganizationAdoptionMembers(organizationId, window, sort, page)
  const hasMore = Boolean(query.data?.hasMore)
  return {
    failed: query.isError,
    loading: query.isFetching,
    retry: () => void query.refetch(),
    rows: query.data?.rows.map((row) => ({
      id: row.userId,
      name: row.name,
      email: row.email,
      image: row.image,
      values: {
        member: row.name,
        department: row.department ?? '',
        daysActive: row.daysActive,
        ...row.uses,
        lastActive: row.lastActiveAt ? dayLabel(row.lastActiveAt) : '',
      },
    })),
    hasMore,
    hasNext: hasMore && page < ADOPTION_MAX_PAGE,
    /** The list and its export both stop at the last page the contract serves. */
    capped: hasMore && page >= ADOPTION_MAX_PAGE,
  }
}

/** Adoption grouped by department, Search MCP tool or Search MCP client. */
export function useAdoptionBreakdown(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  dimension: AdoptionBreakdownDimension
) {
  const query = useOrganizationAdoptionBreakdown(organizationId, window, dimension)
  const labels = BREAKDOWN_LABELS[dimension]
  const mcp = dimension !== 'department'
  return {
    failed: query.isError,
    retry: () => void query.refetch(),
    truncated: Boolean(query.data?.truncated),
    columns: [
      { key: 'label', label: labels.row, kind: 'text', primary: true },
      { key: 'activeMembers', label: 'Active members', kind: 'number' },
      { key: 'total', label: labels.total, kind: 'number' },
      ...(mcp ? [{ key: 'errorRate', label: 'Error rate', kind: 'percent' } as const] : []),
    ] as const,
    rows: query.data?.rows.map((row) => ({
      id: row.id,
      values: {
        label: row.label || labels.unlabeled,
        activeMembers: row.activeMembers,
        total: row.total,
        errorRate: row.total ? (row.failed ?? 0) / row.total : null,
      },
    })),
  }
}
