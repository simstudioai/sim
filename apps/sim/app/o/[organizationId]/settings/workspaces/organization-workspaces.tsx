'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipLink,
  ChipModalError,
  ChipTag,
  cn,
} from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useQueryStates } from 'nuqs'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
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
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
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
 * opens the people who can use it (where a team workspace's budget is managed); a retired member
 * workspace opens its report, where it can be handed to another member or deleted before its
 * retention window ends; inactive ones can be opened or deleted from the list.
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
  const { organization } = useOrganizationContext()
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
        ) : search && workspaces.length === 0 ? (
          <SettingsEmptyState variant='inline'>No workspaces match “{search}”</SettingsEmptyState>
        ) : (
          <>
            {error && !isFetchNextPageError && (
              <SettingsQueryErrorState
                error={error}
                fallback='Failed to refresh workspaces'
                isRetrying={directory.isFetching}
                onRetry={() => void directory.refetch()}
                variant='inline'
              />
            )}
            <div className={cn(isPlaceholderData && 'opacity-50 transition-opacity')}>
              <SettingsList title='Workspaces' empty={EMPTY_GROUP_TEXT[group]}>
                {workspaces.map((workspace) => {
                  const kindTag =
                    group === 'inactive' || workspace.kind === 'managed' ? (
                      <ChipTag variant='gray'>
                        {ORGANIZATION_WORKSPACE_KIND_LABELS[workspace.kind]}
                      </ChipTag>
                    ) : undefined
                  if (group === 'inactive')
                    return (
                      <ActivityRow
                        key={workspace.id}
                        readOnly
                        density='comfortable'
                        title={workspace.name}
                        detail={workspaceDescription(workspace)}
                        textMetadata={kindTag}
                        actions={
                          <>
                            <Chip
                              className={DESTRUCTIVE_HOVER_CLASS}
                              aria-label={`Delete ${workspace.name}`}
                              onClick={() => setArchiving(workspace)}
                            >
                              Delete
                            </Chip>
                            <ChipLink
                              href={`/workspace/${workspace.id}`}
                              prefetch={false}
                              aria-label={`Open ${workspace.name}`}
                            >
                              Open
                            </ChipLink>
                          </>
                        }
                      />
                    )
                  if (workspace.retiredAt)
                    return (
                      <ActivityRow
                        key={workspace.id}
                        density='comfortable'
                        title={workspace.name}
                        detail={workspaceDescription(workspace)}
                        textMetadata={kindTag}
                        onOpen={() => void setParams({ report: workspace.id }, { history: 'push' })}
                      />
                    )
                  return (
                    <ActivityRow
                      key={workspace.id}
                      density='comfortable'
                      title={workspace.name}
                      detail={workspaceDescription(workspace)}
                      textMetadata={kindTag}
                      render={
                        <Link
                          href={
                            group === 'team' || group === 'member'
                              ? organizationRoutes(organizationId).workspacePeople(workspace.id)
                              : `/workspace/${workspace.id}`
                          }
                          prefetch={false}
                        />
                      }
                    />
                  )
                })}
              </SettingsList>
            </div>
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
          </>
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
    </>
  )
}
