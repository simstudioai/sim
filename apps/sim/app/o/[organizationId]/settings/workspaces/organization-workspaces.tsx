'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipDropdown, ChipInput, ChipModalError, ChipTag, cn } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { useQueryStates } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type {
  OrganizationWorkspaceDirectoryEntry,
  OrganizationWorkspaceGroup,
} from '@/lib/api/contracts/organization-workspaces'
import { formatFileSize } from '@/lib/uploads/utils/file'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { InactiveReportToggle } from '@/app/o/[organizationId]/settings/workspaces/inactive-report-toggle'
import {
  organizationWorkspacesParsers,
  organizationWorkspacesUrlKeys,
} from '@/app/o/[organizationId]/settings/workspaces/search-params'
import { TransferWorkspaceModal } from '@/app/o/[organizationId]/settings/workspaces/transfer-workspace-modal'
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
  useDeleteRetiredWorkspace,
  useOrganizationWorkspaceDirectory,
} from '@/hooks/queries/organization-workspaces'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useLoadMoreSentinel } from '@/hooks/use-load-more-sentinel'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const GROUP_OPTIONS = [
  { value: 'team', label: 'Team' },
  { value: 'member', label: 'Member' },
  { value: 'retired', label: 'Retired' },
  { value: 'inactive', label: 'Inactive' },
] as const

/** Groups that list member workspaces, offered only to an organization that has them. */
const MEMBER_GROUPS: readonly OrganizationWorkspaceGroup[] = ['member', 'retired']

const EMPTY_GROUP_TEXT: Record<OrganizationWorkspaceGroup, string> = {
  team: 'No team workspaces',
  member: 'No member workspaces',
  retired: 'No retired workspaces',
  inactive: 'No workspaces have gone unused for 90 days',
}

const KIND_LABELS = { team: 'Team', managed: 'Managed', member: 'Member' } as const

type WorkspaceAction = {
  kind: 'transfer' | 'delete' | 'archive'
  workspace: OrganizationWorkspaceDirectoryEntry
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** Who owns an inactive workspace, when it was last used, and what it still holds. */
function activityDescription(
  activity: NonNullable<OrganizationWorkspaceDirectoryEntry['activity']>
): string {
  return [
    activity.owner?.name,
    `Last visit ${activity.lastVisitAt ? formatDate(new Date(activity.lastVisitAt)) : 'none recorded'}`,
    `Last run ${activity.lastRunAt ? formatDate(new Date(activity.lastRunAt)) : 'never'}`,
    plural(activity.memberCount, 'member'),
    formatFileSize(activity.storageBytes),
    `${activity.deployedWorkflowCount} deployed`,
  ]
    .filter(Boolean)
    .join(' · ')
}

function workspaceDescription(workspace: OrganizationWorkspaceDirectoryEntry): string | undefined {
  if (workspace.activity) return activityDescription(workspace.activity)
  const member = workspace.member ? `${workspace.member.name} · ${workspace.member.email}` : null
  if (workspace.deletesAt) {
    const deletes = `Deletes ${formatDate(new Date(workspace.deletesAt))}`
    return member ? `${member} · ${deletes}` : deletes
  }
  return member ?? undefined
}

interface OrganizationWorkspacesProps {
  organizationId: string
}

/**
 * The organization's workspaces for its administrators, one group at a time and searched on the
 * server, so it stays usable when every member has a member workspace. Retired member workspaces
 * can be handed to another member or deleted before their retention window ends, and inactive
 * ones archived.
 */
export function OrganizationWorkspaces({ organizationId }: OrganizationWorkspacesProps) {
  const { organization } = useOrganizationContext()
  const [params, setParams] = useQueryStates(
    organizationWorkspacesParsers,
    organizationWorkspacesUrlKeys
  )
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setParams({ search: value }, options)
  )
  const search = useSearchFilterValue(params.search, SEARCH_DEBOUNCE_MS).trim()
  /** Member and Retired list nothing for an organization that never had member workspaces. */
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

  const [action, setAction] = useState<WorkspaceAction | null>(null)
  const deleteWorkspace = useDeleteRetiredWorkspace()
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
                href={`/workspace/${workspace.id}`}
                clickLabel={`Open ${workspace.name}`}
                badge={
                  workspace.kind === 'managed' ||
                  (workspace.activity && workspace.kind !== 'team') ? (
                    <ChipTag variant='gray'>{KIND_LABELS[workspace.kind]}</ChipTag>
                  ) : undefined
                }
                navigable={!workspace.retiredAt}
                trailing={
                  workspace.activity ? (
                    <RowActionsMenu
                      label={`${workspace.name} actions`}
                      actions={[
                        {
                          label: 'Delete',
                          destructive: true,
                          onSelect: () => setAction({ kind: 'archive', workspace }),
                        },
                      ]}
                    />
                  ) : workspace.retiredAt ? (
                    <RowActionsMenu
                      label={`${workspace.name} actions`}
                      actions={[
                        {
                          label: 'Transfer',
                          onSelect: () => setAction({ kind: 'transfer', workspace }),
                        },
                        {
                          label: 'Delete',
                          destructive: true,
                          onSelect: () => setAction({ kind: 'delete', workspace }),
                        },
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

      {action?.kind === 'transfer' && (
        <TransferWorkspaceModal
          organizationId={organizationId}
          workspace={action.workspace}
          onClose={() => setAction(null)}
        />
      )}
      <ChipConfirmModal
        open={action?.kind === 'delete'}
        onOpenChange={(open) => {
          if (open || deleteWorkspace.isPending) return
          setAction(null)
          deleteWorkspace.reset()
        }}
        title='Delete workspace'
        text={
          action?.kind === 'delete'
            ? [
                'Delete ',
                { text: action.workspace.name, bold: true },
                action.workspace.deletesAt
                  ? ` now instead of on ${formatDate(new Date(action.workspace.deletesAt))}? Its workflows, files and history are deleted with it.`
                  : '? Its workflows, files and history are deleted with it.',
              ]
            : undefined
        }
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting...',
          pending: deleteWorkspace.isPending,
          disabled: deleteWorkspace.isPending,
          onClick: () => {
            if (action?.kind !== 'delete') return
            deleteWorkspace.mutate(
              { organizationId, workspaceId: action.workspace.id },
              { onSuccess: () => setAction(null) }
            )
          },
        }}
      >
        <ChipModalError>{deleteWorkspace.error?.message}</ChipModalError>
      </ChipConfirmModal>
      <ChipConfirmModal
        open={action?.kind === 'archive'}
        onOpenChange={(open) => {
          if (open || archiveWorkspace.isPending) return
          setAction(null)
          archiveWorkspace.reset()
        }}
        title='Delete workspace'
        text={
          action?.kind === 'archive'
            ? [
                'Delete ',
                { text: action.workspace.name, bold: true },
                '? ',
                {
                  text: 'All its workflows, tables, files, logs, and knowledge bases will be permanently deleted.',
                  error: true,
                },
              ]
            : undefined
        }
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting...',
          pending: archiveWorkspace.isPending,
          disabled: archiveWorkspace.isPending,
          onClick: () => {
            if (action?.kind !== 'archive') return
            archiveWorkspace.mutate(
              { organizationId, workspaceId: action.workspace.id },
              { onSuccess: () => setAction(null) }
            )
          },
        }}
      >
        <ChipModalError>{archiveWorkspace.error?.message}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
