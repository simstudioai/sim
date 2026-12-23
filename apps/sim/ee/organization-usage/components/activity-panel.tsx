'use client'

import { Chip, ChipDropdown, EmptyLine } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { isApiClientError, isBlockingQueryError } from '@/lib/api/client/errors'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { ActivitySummary } from '@/ee/organization-usage/components/activity-summary'
import { ActivityTable } from '@/ee/organization-usage/components/activity-table'
import { useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import {
  useOrganizationActivityBreakdown,
  useOrganizationActivitySummary,
} from '@/hooks/queries/organization-activity'

const DIMENSIONS = [
  { value: 'workspace', label: 'Workspaces' },
  { value: 'workflow', label: 'Workflows' },
  { value: 'member', label: 'Members' },
  { value: 'trigger', label: 'Triggers' },
] as const
const SORTS = [
  { value: 'runs', label: 'Most runs' },
  { value: 'failures', label: 'Most failures' },
  { value: 'duration', label: 'Longest duration' },
] as const

interface ActivityPanelProps {
  organizationId: string
}

export function ActivityPanel({ organizationId }: ActivityPanelProps) {
  const { window, workspace, activityDimension, activitySort, setState } = useUsageWindow()
  const options = { workspaceId: workspace ?? undefined }
  const sort = activityDimension === 'member' ? 'runs' : activitySort
  const summary = useOrganizationActivitySummary(organizationId, window, options)
  const breakdown = useOrganizationActivityBreakdown(
    organizationId,
    window,
    activityDimension,
    sort,
    options
  )
  const breakdownBlocked = isBlockingQueryError(breakdown)
  const rows = breakdownBlocked ? undefined : breakdown.data?.pages.flatMap((page) => page.rows)
  const missing = isApiClientError(summary.error) && summary.error.status === 404
  const backRow = workspace ? (
    <div className='flex flex-wrap items-center gap-2'>
      <Chip
        leftIcon={ArrowLeft}
        onClick={() => void setState({ workspace: null, activityDimension: 'workspace' })}
      >
        All workspaces
      </Chip>
      {!missing && (
        <span className='text-sm text-[var(--text-primary)]'>
          {summary.data?.workspace?.name ?? 'Workspace activity'}
        </span>
      )}
    </div>
  ) : null
  if (workspace && missing) {
    return (
      <>
        {backRow}
        <EmptyLine>Workspace unavailable</EmptyLine>
      </>
    )
  }
  return (
    <>
      {backRow}
      {!summary.isLoading && (
        <SettingsSection label='Activity'>
          <ActivitySummary
            summary={summary.data}
            loading={summary.isPending}
            error={summary.error}
            isRetrying={summary.isFetching}
            onRetry={() => void summary.refetch()}
          />
        </SettingsSection>
      )}
      <SettingsSection label='Breakdown'>
        <div className='flex flex-col gap-3'>
          <div className='flex flex-wrap items-center gap-2'>
            <ChipDropdown
              matchTriggerWidth={false}
              className='max-w-full'
              options={DIMENSIONS}
              value={activityDimension}
              onChange={(value) => void setState({ activityDimension: value })}
              aria-label='Group activity by'
            />
            {activityDimension !== 'member' && (
              <ChipDropdown
                matchTriggerWidth={false}
                className='max-w-full'
                options={SORTS}
                value={sort}
                onChange={(value) => void setState({ activitySort: value })}
                aria-label='Sort activity by'
              />
            )}
          </div>
          {breakdown.error && (breakdownBlocked || !breakdown.isFetchNextPageError) && (
            <SettingsQueryErrorState
              error={breakdown.error}
              fallback="Couldn't load the breakdown"
              isRetrying={breakdown.isFetching}
              onRetry={() => void breakdown.refetch()}
            />
          )}
          {!rows ? null : rows.length === 0 ? (
            <EmptyLine>No activity in this period</EmptyLine>
          ) : (
            <ActivityTable
              rows={rows}
              dimension={activityDimension}
              onSelectWorkspace={(id) =>
                void setState({ workspace: id, activityDimension: 'workflow' }, { history: 'push' })
              }
            />
          )}
          {!breakdownBlocked && (
            <SettingsListPagination
              hasNextPage={breakdown.hasNextPage}
              isFetchingNextPage={breakdown.isFetchingNextPage}
              isFetchNextPageError={breakdown.isFetchNextPageError}
              error={breakdown.error}
              fetchNextPage={breakdown.fetchNextPage}
              fallback="Couldn't load more activity"
            />
          )}
        </div>
      </SettingsSection>
    </>
  )
}
