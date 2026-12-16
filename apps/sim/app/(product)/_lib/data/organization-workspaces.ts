'use client'

import { useState } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { parseAsStringLiteral, useQueryState } from 'nuqs'
import {
  ORGANIZATION_WORKSPACE_GROUPS,
  type OrganizationWorkspaceDirectoryEntry,
  type OrganizationWorkspaceGroup,
} from '@/lib/api/contracts/organization-workspaces'
import { workspaceEntry } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { formatFileSize } from '@/lib/uploads/utils/file-size'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { formatInstantDate } from '@/app/(product)/_lib/shared/time'
import {
  useArchiveOrganizationWorkspace,
  useDeleteRetiredWorkspace,
  useInactiveWorkspaceReport,
  useMemberWorkspaceLookup,
  useOrganizationMemberSearch,
  useOrganizationWorkspaceDirectory,
  useSetInactiveWorkspaceReport,
  useTransferRetiredWorkspace,
} from '@/hooks/queries/organization-workspaces'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useSettingsSearch } from '@/hooks/use-settings-search'

export type { OrganizationWorkspaceDirectoryEntry, OrganizationWorkspaceGroup }

const GROUP_PARAM = parseAsStringLiteral(ORGANIZATION_WORKSPACE_GROUPS).withDefault('team')

/** Groups that list member workspaces, offered only to an organization that has them. */
const MEMBER_GROUPS: readonly OrganizationWorkspaceGroup[] = ['member', 'retired']

function isWorkspaceGroup(value: string): value is OrganizationWorkspaceGroup {
  return ORGANIZATION_WORKSPACE_GROUPS.some((group) => group === value)
}

/** Whether an organization with or without member workspaces has anything under `group`. */
export function offersWorkspaceGroup(
  group: OrganizationWorkspaceGroup,
  hasMemberWorkspaces: boolean
) {
  return hasMemberWorkspaces || !MEMBER_GROUPS.includes(group)
}

/**
 * One group of the organization's workspaces for its administrators, a page at a time and searched
 * on the server, with the group and search in the URL. An organization that never had member
 * workspaces has nothing under Member or Retired, so those fall back to Team.
 */
export function useOrganizationWorkspaceList(organizationId: string, hasMemberWorkspaces: boolean) {
  const [search, setSearch] = useSettingsSearch()
  const [group, setGroup] = useQueryState('group', {
    ...GROUP_PARAM,
    history: 'replace',
    clearOnDefault: true,
  })
  const shown = offersWorkspaceGroup(group, hasMemberWorkspaces) ? group : 'team'
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const directory = useOrganizationWorkspaceDirectory(organizationId, shown, term)
  const error = directory.error
    ? getErrorMessage(directory.error, 'Failed to load workspaces')
    : undefined

  return {
    search,
    setSearch,
    searching: term !== '',
    group: shown,
    setGroup: (next: string) => {
      if (isWorkspaceGroup(next)) void setGroup(next)
    },
    workspaces: directory.data?.pages.flatMap((page) => page.workspaces) ?? [],
    status: directory.status,
    /** A refetch that failed over rows already shown; a failed first page has no rows to keep. */
    refreshError: directory.data && !directory.isFetchNextPageError ? error : undefined,
    error,
    retrying: directory.isFetching,
    retry: () => void directory.refetch(),
    loadMore: {
      hasMore: directory.hasNextPage && !directory.isPlaceholderData,
      loading: directory.isFetchingNextPage,
      error: directory.isFetchNextPageError ? error : undefined,
      onLoadMore: () => void directory.fetchNextPage(),
    },
  }
}

/** Opens a member's member workspace, looked up only when asked rather than per listed member. */
export function useOpenMemberWorkspace(organizationId: string) {
  const lookUp = useMemberWorkspaceLookup(organizationId)
  const router = useRouter()
  const hrefFor = usePlatformHref()
  return async (member: { userId: string; name: string }) => {
    try {
      const workspaceId = await lookUp(member.userId)
      if (workspaceId) router.push(hrefFor(workspaceEntry(workspaceId)))
      else toast.error(`${member.name} has no member workspace`)
    } catch (error) {
      toast.error("Couldn't open member workspace", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** An inactive workspace's owner, last visit and run, and what it still holds, as table values. */
export function inactiveWorkspaceValues(workspace: OrganizationWorkspaceDirectoryEntry) {
  const activity = workspace.activity
  if (!activity) return { owner: null, lastVisit: null, lastRun: null, holds: null }
  return {
    owner: activity.owner?.name ?? null,
    lastVisit: activity.lastVisitAt ? formatInstantDate(activity.lastVisitAt) : 'No visits',
    lastRun: activity.lastRunAt ? formatInstantDate(activity.lastRunAt) : 'Never run',
    holds: [
      plural(activity.memberCount, 'member'),
      formatFileSize(activity.storageBytes),
      plural(activity.deployedWorkflowCount, 'deployed workflow'),
    ].join(' · '),
  }
}

/**
 * The monthly email of the Inactive list to the organization's owners and admins: the saved
 * setting, which stays disabled until it loads and while a change saves, and its load error.
 */
export function useInactiveWorkspaceReportSetting(organizationId: string) {
  const report = useInactiveWorkspaceReport(organizationId)
  const update = useSetInactiveWorkspaceReport()
  return {
    checked: report.data?.enabled ?? false,
    disabled: !report.data || update.isPending,
    error:
      report.error && !report.data
        ? getErrorMessage(report.error, 'Failed to load the report setting')
        : undefined,
    retrying: report.isFetching,
    retry: () => void report.refetch(),
    set: (enabled: boolean) =>
      update.mutate(
        { organizationId, enabled },
        {
          onError: (error) =>
            toast.error("Couldn't save the report setting", {
              description: getErrorMessage(error, 'Please try again in a moment.'),
            }),
        }
      ),
  }
}

/** Deleting an inactive workspace, the same delete its own settings offer; rejects for its confirm. */
export function useDeleteInactiveWorkspaceAction(organizationId: string) {
  const archive = useArchiveOrganizationWorkspace()
  return (workspaceId: string) => archive.mutateAsync({ organizationId, workspaceId })
}

/** Deleting a retired workspace now, before its retention window ends; rejects for its confirm. */
export function useDeleteRetiredWorkspaceAction(organizationId: string) {
  const remove = useDeleteRetiredWorkspace()
  return (workspaceId: string) => remove.mutateAsync({ organizationId, workspaceId })
}

/**
 * Handing a retired workspace to a member: the recipient picked from a server-side member search
 * read once the picker opens, and the transfer, which rejects for its dialog to show.
 */
export function useRetiredWorkspaceTransfer(organizationId: string) {
  const [recipient, setRecipient] = useState<{ userId: string; label: string } | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const term = useSearchFilterValue(query, SEARCH_DEBOUNCE_MS).trim()
  const members = useOrganizationMemberSearch(organizationId, term, { enabled: open })
  const transfer = useTransferRetiredWorkspace()
  const waiting = query.trim() !== term || members.isPlaceholderData
  const matches =
    waiting || members.isRefetchError
      ? []
      : (members.data?.pages ?? []).flatMap((page) =>
          page.data.map((row) => ({
            userId: row.userId,
            label: [row.userName, row.userEmail].filter(Boolean).join(' · ') || row.userId,
          }))
        )

  return {
    recipient,
    select: (userId: string | null) =>
      setRecipient(matches.find((match) => match.userId === userId) ?? null),
    options: matches.map((match) => ({ value: match.userId, label: match.label })),
    query,
    setQuery,
    setOpen,
    searching: term !== '',
    loading: waiting || (members.isFetching && !members.isFetchingNextPage),
    hasMore: members.hasNextPage && !waiting,
    loadMore: () => void members.fetchNextPage(),
    error: members.error ? getErrorMessage(members.error, 'Failed to load members') : undefined,
    retry: () => void members.refetch(),
    reset: () => {
      setRecipient(null)
      setQuery('')
    },
    run: (workspaceId: string) => {
      if (!recipient) throw new Error('Choose the member to transfer it to.')
      return transfer.mutateAsync({ organizationId, workspaceId, userId: recipient.userId })
    },
  }
}
