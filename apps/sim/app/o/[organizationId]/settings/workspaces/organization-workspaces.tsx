'use client'

import { useState } from 'react'
import { ActivityRow, Badge, ChipConfirmModal, ChipDropdown, cn, EmptyLine } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import Link from 'next/link'
import { useQueryStates } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { isBlockingQueryError } from '@/lib/api/client/errors'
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
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  useArchiveOrganizationWorkspace,
  useOrganizationWorkspaceDirectory,
} from '@/hooks/queries/organization-workspaces'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/** The sub-view key of the open retired workspace report. */
const REPORT_PARAM = 'report'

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
  team: 'No team workspaces yet',
  member: 'No member workspaces yet',
  retired: 'No retired workspaces yet',
  deleted: 'No deleted member workspaces yet',
  inactive: 'No inactive workspaces yet',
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
  const reportView = useSettingsSubview({ idParam: REPORT_PARAM })
  const [params, setParams] = useQueryStates(
    organizationWorkspacesParsers,
    organizationWorkspacesUrlKeys
  )
  if (reportView.id) {
    return (
      <RetiredWorkspaceReport
        organizationId={organizationId}
        workspaceId={reportView.id}
        kind={params.kind}
        onKindChange={(kind) => void setParams({ kind })}
        onClose={() => reportView.close()}
      />
    )
  }
  return <WorkspaceDirectory organizationId={organizationId} onOpenReport={reportView.open} />
}

interface WorkspaceDirectoryProps extends OrganizationWorkspacesProps {
  onOpenReport: (workspaceId: string) => void
}

function WorkspaceDirectory({ organizationId, onOpenReport }: WorkspaceDirectoryProps) {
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
    error,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    isPending,
    isPlaceholderData,
  } = directory
  const loadBlocked = isBlockingQueryError(directory)
  const data = loadBlocked ? undefined : directory.data
  const workspaces = data?.pages.flatMap((page) => page.workspaces) ?? []

  const [archiving, setArchiving] = useState<OrganizationWorkspaceDirectoryEntry | null>(null)
  const archiveWorkspace = useArchiveOrganizationWorkspace()

  return (
    <>
      <SettingsPanel
        search={{
          value: params.search,
          onChange: setSearch,
          placeholder: 'Search workspaces…',
          maxLength: 200,
          trailing: (
            <ChipDropdown
              value={group}
              onChange={(value) => {
                const next = groupOptions.find((option) => option.value === value)
                if (next) void setParams({ group: next.value })
              }}
              options={groupOptions}
              matchTriggerWidth={false}
              aria-label='Workspace group'
              variant='ghost'
            />
          ),
        }}
      >
        {group === 'inactive' && <InactiveReportToggle organizationId={organizationId} />}

        {loadBlocked ? (
          <SettingsQueryErrorState
            error={error}
            fallback="Couldn't load workspaces"
            isRetrying={directory.isFetching}
            onRetry={() => void directory.refetch()}
          />
        ) : isPending ? null : search && workspaces.length === 0 ? (
          <EmptyLine>No matching workspaces</EmptyLine>
        ) : (
          <>
            {error && !isFetchNextPageError && (
              <SettingsQueryErrorState
                error={error}
                fallback="Couldn't refresh workspaces"
                isRetrying={directory.isFetching}
                onRetry={() => void directory.refetch()}
              />
            )}
            <div className={cn(isPlaceholderData && 'opacity-50 transition-opacity')}>
              <SettingsList
                title={group === 'inactive' ? 'Workspaces' : undefined}
                empty={EMPTY_GROUP_TEXT[group]}
              >
                {workspaces.map((workspace) => {
                  const kindTag =
                    group === 'inactive' || workspace.kind === 'managed' ? (
                      <Badge>{ORGANIZATION_WORKSPACE_KIND_LABELS[workspace.kind]}</Badge>
                    ) : undefined
                  if (group === 'inactive')
                    return (
                      <ActivityRow
                        key={workspace.id}
                        title={workspace.name}
                        detail={workspaceDescription(workspace)}
                        textMetadata={kindTag}
                        render={<Link href={`/workspace/${workspace.id}`} prefetch={false} />}
                        actions={
                          <SettingsRowActions
                            subject={workspace.name}
                            actions={[deleteAction(() => setArchiving(workspace))]}
                          />
                        }
                      />
                    )
                  if (workspace.retiredAt)
                    return (
                      <ActivityRow
                        key={workspace.id}
                        title={workspace.name}
                        detail={workspaceDescription(workspace)}
                        textMetadata={kindTag}
                        onOpen={() => onOpenReport(workspace.id)}
                      />
                    )
                  return (
                    <ActivityRow
                      key={workspace.id}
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
            <SettingsListPagination
              hasNextPage={hasNextPage && !isPlaceholderData}
              isFetchingNextPage={isFetchingNextPage}
              isFetchNextPageError={isFetchNextPageError}
              error={error}
              fetchNextPage={fetchNextPage}
              fallback="Couldn't load more workspaces"
            />
          </>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={archiving !== null}
        onOpenChange={(open) => {
          if (!open) setArchiving(null)
        }}
        title='Delete workspace'
        text={
          archiving
            ? [
                { text: archiving.name, bold: true },
                ' and its workflows, files and history are deleted',
              ]
            : undefined
        }
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting…',
          onClick: () =>
            archiving &&
            archiveWorkspace.mutateAsync({ organizationId, workspaceId: archiving.id }),
        }}
      />
    </>
  )
}
