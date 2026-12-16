'use client'

import { type ComponentProps, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { DataTable } from '@sim/emcn/data-display'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { workspaceEntry } from '@/lib/navigation/paths'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  type OrganizationWorkspaceDirectoryEntry,
  type OrganizationWorkspaceGroup,
  useDeleteRetiredWorkspaceAction,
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
] as const satisfies readonly { id: OrganizationWorkspaceGroup; label: string }[]

const NAME_COLUMN = { key: 'name', label: 'Name', kind: 'text', primary: true } as const
const MEMBER_COLUMN = { key: 'member', label: 'Member', kind: 'text', showFrom: 'compact' } as const

const COLUMNS: Record<OrganizationWorkspaceGroup, TableProps['columns']> = {
  team: [NAME_COLUMN, { key: 'kind', label: 'Type', kind: 'status', width: 'compact' }],
  member: [NAME_COLUMN, MEMBER_COLUMN],
  retired: [NAME_COLUMN, MEMBER_COLUMN, { key: 'deletes', label: 'Deletes', kind: 'text' }],
}

const EMPTY: Record<OrganizationWorkspaceGroup, string> = {
  team: 'No team workspaces',
  member: 'No member workspaces',
  retired: 'No retired workspaces',
}

function memberLabel(workspace: OrganizationWorkspaceDirectoryEntry) {
  return workspace.member ? `${workspace.member.name} · ${workspace.member.email}` : null
}

/**
 * The organization's workspaces for its administrators, one group at a time and searched on the
 * server, so it stays usable when every member has a member workspace. A retired member workspace
 * can be handed to another member or deleted before its retention window ends.
 */
export default function WorkspacesSection({ organization }: SettingsSectionProps) {
  const organizationId = organization.organization.id
  const { hasMemberWorkspaces } = organization.organization
  const list = useOrganizationWorkspaceList(organizationId, hasMemberWorkspaces)
  const deleteWorkspace = useDeleteRetiredWorkspaceAction(organizationId)
  const hrefFor = usePlatformHref()
  const [transferring, setTransferring] = useState<OrganizationWorkspaceDirectoryEntry | null>(null)
  const [deleting, setDeleting] = useState<OrganizationWorkspaceDirectoryEntry | null>(null)

  const rows: TableProps['rows'] = list.workspaces.map((workspace) => ({
    id: workspace.id,
    values: {
      name: workspace.name,
      kind: workspace.kind === 'managed' ? 'Managed' : 'Team',
      member: memberLabel(workspace),
      deletes: workspace.deletesAt ? formatInstantDate(workspace.deletesAt) : null,
    },
    ...(workspace.retiredAt
      ? {
          menu: {
            label: `Actions for ${workspace.name}`,
            actions: [
              { id: 'transfer', label: 'Transfer', onSelect: () => setTransferring(workspace) },
              {
                id: 'delete',
                label: 'Delete',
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
              tabs={
                hasMemberWorkspaces
                  ? {
                      label: 'Workspaces shown',
                      items: GROUPS,
                      current: list.group,
                      onSelect: list.setGroup,
                    }
                  : undefined
              }
              toolbar={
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
              rowActions={list.group === 'retired'}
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
    </>
  )
}
