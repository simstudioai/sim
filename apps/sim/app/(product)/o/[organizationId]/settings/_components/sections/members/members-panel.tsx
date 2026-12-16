'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { FilterMenu } from '@/app/(product)/_components/filter-menu/filter-menu'
import { OrganizationInviteModal } from '@/app/(product)/_components/invite-modal/invite-modal'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { useMemberSearch, useMembers, useMemberWorkspace } from '@/app/(product)/_lib/data/members'
import type { PlatformOrganization } from '@/app/(product)/_lib/data/organization-model'
import {
  filterRoster,
  type InvitationRowModel,
  type MemberRowModel,
} from '@/app/(product)/_lib/shared/members'
import { ManageCreditsModal } from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/manage-credits-modal'
import {
  invitationRow,
  memberColumns,
  memberRow,
  workspaceInvitationRow,
  workspaceMemberRow,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/members/member-rows'
import {
  type RemovalTarget,
  RemoveMemberModal,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/members/remove-member-modal'
import { SeatsOverview } from '@/app/(product)/o/[organizationId]/settings/_components/sections/members/seats-overview'
import { TransferOwnershipModal } from '@/app/(product)/o/[organizationId]/settings/_components/sections/members/transfer-ownership-modal'

interface MembersPanelProps {
  organization: PlatformOrganization
}

interface WorkspaceRemoval {
  userId: string
  name: string
  workspaceId: string
  workspaceName: string
}

/**
 * Organization Members (docs/platform-brief.md L656): seats against the plan, then everyone in one
 * people table, as the workspace's Teammates tab lists them. Search, the workspace filter and Invite
 * share its toolbar; a workspace picked in the filter lists its members with their access there.
 */
export function MembersPanel({ organization }: MembersPanelProps) {
  const members = useMembers(organization)
  const { search, setSearch } = useMemberSearch()
  const { workspaceId, setWorkspaceId } = useMemberWorkspace()
  const { copy } = useClipboard()
  const [inviting, setInviting] = useState(false)
  const [removal, setRemoval] = useState<RemovalTarget | null>(null)
  const [transferring, setTransferring] = useState(false)
  const [credits, setCredits] = useState<MemberRowModel | null>(null)
  const [workspaceRemoval, setWorkspaceRemoval] = useState<WorkspaceRemoval | null>(null)
  const [revoking, setRevoking] = useState<InvitationRowModel | null>(null)
  const { roster, actions, canManage, viewerId } = members
  const workspaces = roster.model?.workspaces ?? []
  const workspace = workspaces.find((candidate) => candidate.id === workspaceId)
  const visible = roster.model && filterRoster(roster.model, search)
  const context = { actions, canManage, copy: (text: string) => void copy(text) }

  const rows = !visible
    ? []
    : workspace
      ? (() => {
          const shown = visible.workspaces.find((candidate) => candidate.id === workspace.id)
          if (!shown) return []
          return [
            ...shown.members.map((row) =>
              workspaceMemberRow(row, {
                ...context,
                workspaceId: shown.id,
                onRemove: (member) =>
                  setWorkspaceRemoval({
                    userId: member.userId,
                    name: member.name || member.email,
                    workspaceId: shown.id,
                    workspaceName: shown.name,
                  }),
              })
            ),
            ...shown.invitations.map((row) =>
              workspaceInvitationRow(row, {
                ...context,
                workspaceId: shown.id,
                onRevoke: setRevoking,
              })
            ),
          ]
        })()
      : [
          ...visible.members.map((row) =>
            memberRow(row, {
              ...context,
              onRemove: (member) =>
                setRemoval(
                  member.isSelf
                    ? { userId: member.userId, isSelf: true }
                    : {
                        userId: member.userId,
                        isSelf: false,
                        name: member.name || member.email,
                        isExternal: member.role === 'external',
                      }
                ),
              onManageCredits: setCredits,
              onTransfer: () => setTransferring(true),
              onOpenWorkspace: members.openMemberWorkspace,
            })
          ),
          ...visible.invitations.map((row) =>
            invitationRow(row, { ...context, onRevoke: setRevoking })
          ),
        ]

  const empty = !visible
    ? ''
    : search.trim()
      ? 'No matching members'
      : workspace
        ? 'No members in this workspace'
        : 'No members yet'

  return (
    <SectionStack>
      {members.seats.visible && <SeatsOverview seats={members.seats} />}

      {roster.status !== 'pending' && !visible ? (
        <FailureNotice
          title='Failed to load organization members'
          message={roster.error?.message ?? 'The roster is unavailable.'}
          retrying={roster.retrying}
          onRetry={roster.retry}
        />
      ) : (
        <DataTable
          title='Members'
          titleHidden
          rowActions
          virtualized
          empty={empty}
          toolbar={
            <SearchField
              variant='quiet'
              label='Search members'
              placeholder='Search members…'
              value={search}
              onValueChange={setSearch}
            />
          }
          toolbarEnd={
            <>
              {workspaces.length > 0 && (
                <FilterMenu
                  label='Filter members'
                  filters={[
                    {
                      label: 'Workspace',
                      inline: true,
                      choices: workspaces.map(({ id, name }) => ({ value: id, label: name })),
                      selected: workspace ? [workspace.id] : [],
                      onChange: ([next]) => void setWorkspaceId(next ?? null),
                    },
                  ]}
                />
              )}
              {canManage && (
                <Button
                  variant='outline'
                  disabled={!members.canInvite}
                  disabledReason='Invitations are turned off for this organization'
                  onClick={() => setInviting(true)}
                >
                  Invite
                </Button>
              )}
            </>
          }
          columns={memberColumns(workspace ? 'workspace' : 'organization')}
          rows={rows}
        />
      )}

      {members.canLeave && viewerId && (
        <SettingsSection title='Membership'>
          <SettingsRow label='Organization membership' description='Leave this organization'>
            <Button
              variant='destructive'
              size='sm'
              onClick={() => setRemoval({ userId: viewerId, isSelf: true })}
            >
              Leave organization
            </Button>
          </SettingsRow>
        </SettingsSection>
      )}
      {canManage && (
        <OrganizationInviteModal
          open={inviting}
          onOpenChange={setInviting}
          canInvite={members.canInvite}
        />
      )}
      <RemoveMemberModal target={removal} onClose={() => setRemoval(null)} />
      <AlertDialog
        target={workspaceRemoval}
        onClose={() => setWorkspaceRemoval(null)}
        title={({ name, workspaceName }) => `Remove ${name} from ${workspaceName}`}
        description='They lose access to every workflow, table and file in it'
        confirmLabel='Remove'
        pendingLabel='Removing…'
        onConfirm={({ userId, workspaceId: id }) => actions.removeFromWorkspace(userId, id)}
      />
      <AlertDialog
        target={revoking}
        onClose={() => setRevoking(null)}
        title={({ email }) => `Revoke invite for ${email}`}
        description='The invite link stops working, along with access to every workspace it grants'
        confirmLabel='Revoke'
        pendingLabel='Revoking…'
        onConfirm={({ id }) => actions.revokeInvitation(id)}
      />
      <TransferOwnershipModal
        open={transferring}
        onClose={() => setTransferring(false)}
        roster={roster.model}
        hasPaidSubscription={members.seats.hasPaidSubscription}
      />
      {credits && (
        <ManageCreditsModal
          key={credits.userId}
          member={{ userId: credits.userId, name: credits.name || credits.email }}
          onClose={() => setCredits(null)}
        />
      )}
    </SectionStack>
  )
}
