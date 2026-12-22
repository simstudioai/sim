'use client'

import { type ComponentProps, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { DataTable } from '@sim/emcn/data-display'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { workspaceEntry } from '@/lib/navigation/paths'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import {
  inactiveWorkspaceValues,
  type OrganizationWorkspaceDirectoryEntry,
  type OrganizationWorkspaceGroup,
  offersWorkspaceGroup,
  useDeleteInactiveWorkspaceAction,
  useDeleteRetiredWorkspaceAction,
  useInactiveWorkspaceReportSetting,
  useOrganizationWorkspaceList,
} from '@/app/(product)/_lib/data/organization-workspaces'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { formatInstantDate } from '@/app/(product)/_lib/shared/time'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import { TransferWorkspaceModal } from '@/app/(product)/o/[organizationId]/settings/_components/sections/workspaces/transfer-workspace-modal'

type TableProps = ComponentProps<typeof DataTable>

const GROUPS = [
  { id: 'team', label: 'Team' },
  { id: 'member', label: 'Member' },
  { id: 'retired', label: 'Retired' },
  { id: 'inactive', label: 'Inactive' },
] as const satisfies readonly { id: OrganizationWorkspaceGroup; label: string }[]

const NAME_COLUMN = { key: 'name', label: 'Name', kind: 'text', primary: true } as const
const MEMBER_COLUMN = { key: 'member', label: 'Member', kind: 'text', showFrom: 'compact' } as const

const COLUMNS: Record<OrganizationWorkspaceGroup, TableProps['columns']> = {
  team: [NAME_COLUMN, { key: 'kind', label: 'Type', kind: 'status', width: 'compact' }],
  member: [NAME_COLUMN, MEMBER_COLUMN],
  retired: [NAME_COLUMN, MEMBER_COLUMN, { key: 'deletes', label: 'Deletes', kind: 'text' }],
  inactive: [
    NAME_COLUMN,
    { key: 'kind', label: 'Type', kind: 'status', width: 'compact' },
    { key: 'owner', label: 'Owner', kind: 'text', showFrom: 'compact' },
    { key: 'lastVisit', label: 'Last visit', kind: 'text', showFrom: 'compact' },
    { key: 'lastRun', label: 'Last run', kind: 'text', showFrom: 'wide' },
    { key: 'holds', label: 'Holds', kind: 'text', showFrom: 'wide' },
  ],
}

const KIND_LABELS: Record<OrganizationWorkspaceDirectoryEntry['kind'], string> = {
  team: 'Team',
  member: 'Member',
  managed: 'Managed',
}

const EMPTY: Record<OrganizationWorkspaceGroup, string> = {
  team: 'No team workspaces',
  member: 'No member workspaces',
  retired: 'No retired workspaces',
  inactive: 'No inactive workspaces',
}

function memberLabel(workspace: OrganizationWorkspaceDirectoryEntry) {
  return workspace.member ? `${workspace.member.name} · ${workspace.member.email}` : null
}

/** The monthly email of the Inactive list to owners and admins, above the list it sends. */
function InactiveReportSetting({ organizationId }: { organizationId: string }) {
  const report = useInactiveWorkspaceReportSetting(organizationId)
  if (report.error)
    return (
      <FailureNotice message={report.error} retrying={report.retrying} onRetry={report.retry} />
    )
  return (
    <SwitchRow
      label='Monthly report'
      description='Email this list to owners and admins each month'
      checked={report.checked}
      disabled={report.disabled}
      onCheckedChange={report.set}
    />
  )
}

/**
 * The organization's workspaces for its administrators, one group at a time and searched on the
 * server, so it stays usable when every member has a member workspace. A retired member workspace
 * can be handed to another member or deleted before its retention window ends, and a workspace
 * nobody has used for 90 days deleted from the Inactive list.
 */
export default function WorkspacesSection({ organization }: SettingsSectionProps) {
  const organizationId = organization.organization.id
  const { hasMemberWorkspaces } = organization.organization
  const list = useOrganizationWorkspaceList(organizationId, hasMemberWorkspaces)
  const deleteWorkspace = useDeleteRetiredWorkspaceAction(organizationId)
  const deleteInactive = useDeleteInactiveWorkspaceAction(organizationId)
  const hrefFor = usePlatformHref()
  const [transferring, setTransferring] = useState<OrganizationWorkspaceDirectoryEntry | null>(null)
  const [deleting, setDeleting] = useState<OrganizationWorkspaceDirectoryEntry | null>(null)
  const [deletingInactive, setDeletingInactive] =
    useState<OrganizationWorkspaceDirectoryEntry | null>(null)
  const inactive = list.group === 'inactive'

  const rows: TableProps['rows'] = list.workspaces.map((workspace) => ({
    id: workspace.id,
    values: {
      name: workspace.name,
      kind: KIND_LABELS[workspace.kind],
      member: memberLabel(workspace),
      deletes: workspace.deletesAt ? formatInstantDate(workspace.deletesAt) : null,
      ...inactiveWorkspaceValues(workspace),
    },
    ...(inactive
      ? {
          menu: {
            label: 'Workspace actions',
            actions: [
              {
                id: 'delete',
                label: 'Delete',
                icon: 'trash',
                destructive: true,
                onSelect: () => setDeletingInactive(workspace),
              },
            ],
          },
        }
      : workspace.retiredAt
        ? {
            menu: {
              label: 'Workspace actions',
              actions: [
                {
                  id: 'transfer',
                  label: 'Transfer',
                  icon: 'arrow-right',
                  onSelect: () => setTransferring(workspace),
                },
                {
                  id: 'delete',
                  label: 'Delete',
                  icon: 'trash',
                  destructive: true,
                  separatorBefore: true,
                  onSelect: () => setDeleting(workspace),
                },
              ],
            },
          }
        : { href: hrefFor(workspaceEntry(workspace.id)) }),
  }))

  return (
    <>
      <SettingsPageHeader />
      <SectionStack>
        {inactive && <InactiveReportSetting organizationId={organizationId} />}
        {list.status === 'error' ? (
          <FailureNotice
            message={list.error ?? 'Failed to load workspaces'}
            retrying={list.retrying}
            onRetry={list.retry}
          />
        ) : (
          <>
            {list.refreshError && (
              <FailureNotice
                message={list.refreshError}
                retrying={list.retrying}
                onRetry={list.retry}
              />
            )}
            <DataTable
              title='Workspaces'
              titleHidden
              tabs={{
                label: 'Workspaces shown',
                items: GROUPS.filter(({ id }) => offersWorkspaceGroup(id, hasMemberWorkspaces)),
                current: list.group,
                onSelect: list.setGroup,
              }}
              search={
                <SearchField
                  variant='quiet'
                  label='Search workspaces'
                  placeholder='Search workspaces or members…'
                  maxLength={200}
                  value={list.search}
                  onValueChange={list.setSearch}
                />
              }
              columns={COLUMNS[list.group]}
              rows={rows}
              rowActions={list.group === 'retired' || inactive}
              virtualized
              loadMore={list.loadMore}
              empty={
                list.status === 'pending'
                  ? ''
                  : list.searching
                    ? 'No matching workspaces'
                    : EMPTY[list.group]
              }
            />
          </>
        )}
      </SectionStack>
      <TransferWorkspaceModal
        organizationId={organizationId}
        workspace={transferring}
        onClose={() => setTransferring(null)}
      />
      <AlertDialog
        target={deleting}
        onClose={() => setDeleting(null)}
        title={({ name }) => `Delete ${name}`}
        description='Its workflows, files and history are deleted with it, before its retention window ends'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={({ id }) => deleteWorkspace(id)}
      />
      <AlertDialog
        target={deletingInactive}
        onClose={() => setDeletingInactive(null)}
        title={({ name }) => `Delete ${name}`}
        description='Its workflows, files and history are deleted with it'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={({ id }) => deleteInactive(id)}
      />
    </>
  )
}
