'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipDropdown, ChipInput, ChipModalError, ChipTag, cn } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import dynamic from 'next/dynamic'
import { useQueryStates } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import {
  ORGANIZATION_WORKSPACE_KIND_LABELS,
  type OrganizationWorkspaceDirectoryEntry,
  type OrganizationWorkspaceGroup,
} from '@/lib/api/contracts/organization-workspaces'
import { countLabel } from '@/lib/core/utils/count-label'
import { organizationRoutes } from '@/lib/navigation/paths'
import { formatFileSize } from '@/lib/uploads/utils/file'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { deletionText } from '@/app/o/[organizationId]/settings/workspaces/format'
import { InactiveReportToggle } from '@/app/o/[organizationId]/settings/workspaces/inactive-report-toggle'
import { RetiredWorkspaceReport } from '@/app/o/[organizationId]/settings/workspaces/retired-workspace-report'
import {
  organizationWorkspacesParsers,
  organizationWorkspacesUrlKeys,
} from '@/app/o/[organizationId]/settings/workspaces/search-params'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import {
  useArchiveOrganizationWorkspace,
  useOrganizationWorkspaceDirectory,
} from '@/hooks/queries/organization-workspaces'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useLoadMoreSentinel } from '@/hooks/use-load-more-sentinel'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/** Loaded only when an admin who can manage budgets opens one. */
const WorkspaceBudgetModal = dynamic(
  () =>
    import('@/ee/organization-usage/components/workspace-budget-modal').then(
      (m) => m.WorkspaceBudgetModal
    ),
  { loading: () => null }
)

const GROUP_OPTIONS = [
  { value: 'team', label: 'Team' },
  { value: 'member', label: 'Member' },
  { value: 'retired', label: 'Retired' },
  { value: 'deleted', label: 'Deleted' },
  { value: 'inactive', label: 'Inactive' },
] as const

/** Groups that list member workspaces, offered only to an organization that has them. */
const MEMBER_GROUPS: readonly OrganizationWorkspaceGroup[] = ['member', 'retired', 'deleted']

const EMPTY_GROUP_TEXT: Record<OrganizationWorkspaceGroup, string> = {
  team: 'No team workspaces',
  member: 'No member workspaces',
  retired: 'No retired workspaces',
  deleted: 'No deleted member workspaces',
  inactive: 'No inactive workspaces',
}

/** Who owns an inactive workspace, when it was last used, and what it still holds. */
function activityDescription(
  activity: NonNullable<OrganizationWorkspaceDirectoryEntry['activity']>
): string {
  return [
    activity.owner?.name,
    activity.lastVisitAt ? `Last visit ${formatDate(new Date(activity.lastVisitAt))}` : 'No visits',
    activity.lastRunAt ? `Last run ${formatDate(new Date(activity.lastRunAt))}` : 'Never run',
    countLabel(activity.memberCount, 'member'),
    formatFileSize(activity.storageBytes),
    countLabel(activity.deployedWorkflowCount, 'deployed workflow'),
  ]
    .filter(Boolean)
    .join(' · ')
}

function workspaceDescription(workspace: OrganizationWorkspaceDirectoryEntry): string | undefined {
  if (workspace.activity) return activityDescription(workspace.activity)
  const member = workspace.member ? `${workspace.member.name} · ${workspace.member.email}` : null
  if (workspace.retiredAt) {
    const deletes = deletionText({
      deletesAt: workspace.deletesAt,
      deletedAt: workspace.deletedAt,
    })
    return member ? `${member} · ${deletes}` : deletes
  }
  return member ?? undefined
}

interface OrganizationWorkspacesProps {
  organizationId: string
}

/**
 * The organization's workspaces for its administrators, one group at a time and searched on the
 * server, so it stays usable when every member has a member workspace. A team or member workspace
 * opens the people who can use it; a retired member workspace opens its report, where it can be
 * handed to another member or deleted before its retention window ends; inactive ones can be
 * archived from the list.
 */
export function OrganizationWorkspaces({ organizationId }: OrganizationWorkspacesProps) {
  const [params, setParams] = useQueryStates(
    organizationWorkspacesParsers,
    organizationWorkspacesUrlKeys
  )
  if (params.report) {
    return (
      <RetiredWorkspaceReport
        organizationId={organizationId}
        workspaceId={params.report}
        kind={params.kind}
        onKindChange={(kind) => void setParams({ kind })}
        onClose={() => void setParams({ report: null, kind: null })}
      />
    )
  }
  return <WorkspaceDirectory organizationId={organizationId} />
}

function WorkspaceDirectory({ organizationId }: OrganizationWorkspacesProps) {
  const { organization, settingsFeatures } = useOrganizationContext()
  const [params, setParams] = useQueryStates(
    organizationWorkspacesParsers,
    organizationWorkspacesUrlKeys
  )
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setParams({ search: value }, options)
  )
  const search = useSearchFilterValue(params.search, SEARCH_DEBOUNCE_MS).trim()
  /** Member, Retired and Deleted list nothing for an organization that never had member workspaces. */
  const group =
    organization.hasMemberWorkspaces || !MEMBER_GROUPS.includes(params.group)
      ? params.group
      : 'team'
  const groupOptions = organization.hasMemberWorkspaces
    ? GROUP_OPTIONS
    : GROUP_OPTIONS.filter((option) => !MEMBER_GROUPS.includes(option.value))

  const directory = useOrganizationWorkspaceDirectory(organizationId, group, search)
  const {
    data,
    error,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    isPending,
    isPlaceholderData,
  } = directory
  const workspaces = data?.pages.flatMap((page) => page.workspaces) ?? []
  const loadMoreRef = useLoadMoreSentinel({
    onLoadMore: fetchNextPage,
    enabled: hasNextPage && !isFetchingNextPage && !isFetchNextPageError && !isPlaceholderData,
  })

  const [archiving, setArchiving] = useState<OrganizationWorkspaceDirectoryEntry | null>(null)
  const archiveWorkspace = useArchiveOrganizationWorkspace()
  const [budgeting, setBudgeting] = useState<OrganizationWorkspaceDirectoryEntry | null>(null)
  /** Budgets exist only on Sim-hosted plans, and their settings only where Insights is offered. */
  const canManageBudgets = settingsFeatures.hosted && settingsFeatures.hasEnterprisePlan

  return (
    <>
      <SettingsPanel>
        <div className='flex items-center gap-2'>
          <ChipInput
            icon={Search}
            className='min-w-0 flex-1'
            placeholder='Search workspaces or members...'
            value={params.search}
            onChange={(event) => setSearch(event.target.value)}
            maxLength={200}
            autoComplete='off'
          />
          <ChipDropdown
            value={group}
            onChange={(value) => {
              const next = groupOptions.find((option) => option.value === value)
              if (next) void setParams({ group: next.value })
            }}
            options={groupOptions}
            matchTriggerWidth={false}
            aria-label='Workspace group'
          />
        </div>

        {group === 'inactive' && <InactiveReportToggle organizationId={organizationId} />}

        {error && !data ? (
          <SettingsQueryErrorState
            error={error}
            fallback='Failed to load workspaces'
            isRetrying={directory.isFetching}
            onRetry={() => void directory.refetch()}
          />
        ) : isPending ? (
          <SettingsEmptyState variant='inline'>
            <span role='status'>Loading workspaces...</span>
          </SettingsEmptyState>
        ) : workspaces.length === 0 ? (
          <SettingsEmptyState variant={search ? 'inline' : 'fill'}>
            {search ? `No workspaces match “${search}”` : EMPTY_GROUP_TEXT[group]}
          </SettingsEmptyState>
        ) : (
          <div
            className={cn(
              RESOURCE_LIST_STACK,
              isPlaceholderData && 'opacity-50 transition-opacity'
            )}
          >
            {error && !isFetchNextPageError && (
              <SettingsQueryErrorState
                error={error}
                fallback='Failed to refresh workspaces'
                isRetrying={directory.isFetching}
                onRetry={() => void directory.refetch()}
                variant='inline'
              />
            )}
            {workspaces.map((workspace) => (
              <SettingsResourceRow
                key={workspace.id}
                title={workspace.name}
                description={workspaceDescription(workspace)}
                {...(workspace.retiredAt
                  ? {
                      onClick: () => void setParams({ report: workspace.id }, { history: 'push' }),
                      clickLabel: `Open the report for ${workspace.name}`,
                    }
                  : {
                      href:
                        group === 'team' || group === 'member'
                          ? organizationRoutes(organizationId).workspacePeople(workspace.id)
                          : `/workspace/${workspace.id}`,
                      prefetch: false,
                      clickLabel: `Open ${workspace.name}`,
                    })}
                badge={
                  group === 'inactive' || workspace.kind === 'managed' ? (
                    <ChipTag variant='gray'>
                      {ORGANIZATION_WORKSPACE_KIND_LABELS[workspace.kind]}
                    </ChipTag>
                  ) : undefined
                }
                navigable={group !== 'inactive'}
                trailing={
                  group === 'inactive' ? (
                    <RowActionsMenu
                      label={`${workspace.name} actions`}
                      actions={[
                        {
                          label: 'Delete',
                          destructive: true,
                          onSelect: () => setArchiving(workspace),
                        },
                      ]}
                    />
                  ) : group === 'team' && canManageBudgets ? (
                    <RowActionsMenu
                      label={`${workspace.name} actions`}
                      actions={[
                        { label: 'Manage budget', onSelect: () => setBudgeting(workspace) },
                      ]}
                    />
                  ) : undefined
                }
              />
            ))}
            {isFetchNextPageError ? (
              <SettingsQueryErrorState
                error={error}
                fallback='Failed to load more workspaces'
                isRetrying={isFetchingNextPage}
                onRetry={() => void fetchNextPage()}
                variant='inline'
              />
            ) : (
              <div ref={loadMoreRef} aria-hidden />
            )}
          </div>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={archiving !== null}
        onOpenChange={(open) => {
          if (open || archiveWorkspace.isPending) return
          setArchiving(null)
          archiveWorkspace.reset()
        }}
        title='Delete workspace'
        text={
          archiving
            ? [
                'Delete ',
                { text: archiving.name, bold: true },
                '? Its workflows, files and history are deleted with it.',
              ]
            : undefined
        }
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting...',
          pending: archiveWorkspace.isPending,
          disabled: archiveWorkspace.isPending,
          onClick: () => {
            if (!archiving) return
            archiveWorkspace.mutate(
              { organizationId, workspaceId: archiving.id },
              { onSuccess: () => setArchiving(null) }
            )
          },
        }}
      >
        <ChipModalError>{archiveWorkspace.error?.message}</ChipModalError>
      </ChipConfirmModal>
      {budgeting && (
        <WorkspaceBudgetModal
          open
          onOpenChange={() => setBudgeting(null)}
          organizationId={organizationId}
          workspaceId={budgeting.id}
          workspaceName={budgeting.name}
          teamWorkspace
        />
      )}
    </>
  )
}
