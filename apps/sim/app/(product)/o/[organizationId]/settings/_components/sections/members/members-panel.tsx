'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { FilterMenu } from '@/app/(product)/_components/filter-menu/filter-menu'
import { OrganizationInviteModal } from '@/app/(product)/_components/invite-modal/invite-modal'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import {
  type SelectionChange,
  useMemberSearch,
  useMembers,
  useMemberWorkspace,
} from '@/app/(product)/_lib/data/members'
import type { PlatformOrganization } from '@/app/(product)/_lib/data/organization-model'
import {
  filterRoster,
  type InvitationRowModel,
  type MemberRowModel,
  ORGANIZATION_ROLE_OPTIONS,
  settleEach,
  WORKSPACE_ROLE_OPTIONS,
  type WorkspaceInvitationRowModel,
  type WorkspaceMemberRowModel,
} from '@/app/(product)/_lib/shared/members'
import { plural } from '@/app/(product)/_lib/shared/plural'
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

const OWN_ACCESS_REASON = 'You cannot change your own access'
const OWN_ROLE_REASON = 'You cannot change your own role'
const OWNER_ROLE_REASON = "Transfer ownership to change the owner's role"
const EXTERNAL_ROLE_REASON = 'External members have no organization role'
const ORG_ADMIN_REASON = 'Organization admins are automatically workspace admins'
const OWNER_REMOVAL_REASON = 'Transfer ownership to remove the owner'
const MIXED_REMOVAL_REASON = 'Remove members and revoke invites separately'

/** A row as the selection's bulk actions see it, under the same guards as the row's own controls. */
interface Selectable {
  key: string
  /** How a confirm names the row: a member's name, an invite's address. */
  label: string
  invite: boolean
  /** The workspace a removal takes them out of; absent in the organization's roster. */
  workspaceName?: string
  /** The role or access the row holds now. */
  current: string
  /**
   * Removes or revokes the row; for an organization member, the target whose owned credentials
   * the confirm checks first; or why Remove access cannot take it.
   */
  remove: (() => Promise<unknown>) | RemovalTarget | string
  /** The row's role or access change, or why that cannot change here. */
  change: SelectionChange | string
}

const selectable = ({ remove, change }: Selectable) =>
  typeof remove !== 'string' || typeof change !== 'string'

function removalTitle(targets: readonly Selectable[]): string {
  const [first] = targets
  if (targets.every((target) => target.invite))
    return targets.length === 1
      ? `Revoke invite for ${first.label}`
      : `Revoke ${plural(targets.length, 'invite')}`
  const who = targets.length === 1 ? first.label : plural(targets.length, 'person', 'people')
  return first.workspaceName ? `Remove ${who} from ${first.workspaceName}` : `Remove ${who}`
}

function removalDescription(targets: readonly Selectable[]): string {
  const invites = targets.filter((target) => target.invite).length
  if (invites === 0) return 'They lose access to every workflow, table and file in it'
  if (invites < targets.length)
    return 'Members lose access to every workflow, table and file in it, and the invites stop working'
  return invites === 1
    ? 'The invite link stops working, along with access to every workspace it grants'
    : 'The invite links stop working, along with access to every workspace they grant'
}

/**
 * Organization Members (docs/platform-brief.md L656): seats against the plan, then everyone in one
 * people table, as the workspace's Teammates tab lists them. Search, the workspace filter and Invite
 * share its toolbar; a workspace picked in the filter lists its members with their access there.
 * Admins select rows to remove or re-role them together, under each row's own guards.
 */
export function MembersPanel({ organization }: MembersPanelProps) {
  const members = useMembers(organization)
  const { search, setSearch } = useMemberSearch()
  const { workspaceId, setWorkspaceId } = useMemberWorkspace()
  const { copy } = useClipboard()
  const [inviting, setInviting] = useState(false)
  const [removal, setRemoval] = useState<readonly RemovalTarget[] | null>(null)
  const [transferring, setTransferring] = useState(false)
  const [credits, setCredits] = useState<MemberRowModel | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [removing, setRemoving] = useState<readonly Selectable[] | null>(null)
  const { roster, actions, canManage, viewerId } = members
  const workspaces = roster.model?.workspaces ?? []
  const workspace = workspaces.find((candidate) => candidate.id === workspaceId)
  const visible = roster.model && filterRoster(roster.model, search)
  const context = { actions, canManage, copy: (text: string) => void copy(text) }

  function workspaceMember(member: WorkspaceMemberRowModel, group: { id: string; name: string }) {
    const bulk: Selectable = {
      key: member.key,
      label: member.name || member.email,
      invite: false,
      workspaceName: group.name,
      current: member.permission,
      remove: member.canRemoveFromWorkspace
        ? () => actions.removeFromWorkspace(member.userId, group.id)
        : member.isSelf
          ? OWN_ACCESS_REASON
          : (member.lockReason ?? ORG_ADMIN_REASON),
      change: member.canEditPermission
        ? {
            key: member.key,
            kind: 'workspace-member',
            userId: member.userId,
            workspaceId: group.id,
          }
        : (member.lockReason ?? OWN_ACCESS_REASON),
    }
    const row = workspaceMemberRow(member, {
      ...context,
      workspaceId: group.id,
      onRemove: () => setRemoving([bulk]),
    })
    return { row, bulk }
  }

  function workspaceInvitation(
    invitation: WorkspaceInvitationRowModel,
    group: { id: string; name: string }
  ) {
    const bulk: Selectable = {
      key: invitation.key,
      label: invitation.email,
      invite: true,
      workspaceName: group.name,
      current: invitation.permission,
      remove: () => actions.revokeInvitation(invitation.id),
      change: {
        key: invitation.key,
        kind: 'workspace-invitation',
        invitationId: invitation.id,
        workspaceId: group.id,
      },
    }
    const row = workspaceInvitationRow(invitation, {
      ...context,
      workspaceId: group.id,
      onRevoke: () => setRemoving([bulk]),
    })
    return { row, bulk }
  }

  // Removing someone from the organization first discloses the credentials they own.
  function organizationMember(member: MemberRowModel) {
    const target: RemovalTarget = member.isSelf
      ? { userId: member.userId, isSelf: true }
      : {
          userId: member.userId,
          isSelf: false,
          name: member.name || member.email,
          isExternal: member.role === 'external',
        }
    const bulk: Selectable = {
      key: member.key,
      label: member.name || member.email,
      invite: false,
      current: member.role,
      remove: member.canRemove ? target : member.isSelf ? OWN_ACCESS_REASON : OWNER_REMOVAL_REASON,
      change:
        member.canEditRole && member.roleLockReason === null
          ? { key: member.key, kind: 'member', userId: member.userId }
          : (member.roleLockReason ??
            (member.isSelf
              ? OWN_ROLE_REASON
              : member.role === 'owner'
                ? OWNER_ROLE_REASON
                : EXTERNAL_ROLE_REASON)),
    }
    const row = memberRow(member, {
      ...context,
      onRemove: () => setRemoval([target]),
      onManageCredits: setCredits,
      onTransfer: () => setTransferring(true),
      onOpenWorkspace: members.openMemberWorkspace,
    })
    return { row, bulk }
  }

  function organizationInvitation(invitation: InvitationRowModel) {
    const bulk: Selectable = {
      key: invitation.key,
      label: invitation.email,
      invite: true,
      current: invitation.role,
      remove: () => actions.revokeInvitation(invitation.id),
      change: invitation.isExternal
        ? EXTERNAL_ROLE_REASON
        : { key: invitation.key, kind: 'invitation', invitationId: invitation.id },
    }
    const row = invitationRow(invitation, { ...context, onRevoke: () => setRemoving([bulk]) })
    return { row, bulk }
  }

  const shown = workspace && visible?.workspaces.find((candidate) => candidate.id === workspace.id)
  const entries = !visible
    ? []
    : workspace
      ? shown
        ? [
            ...shown.members.map((member) => workspaceMember(member, shown)),
            ...shown.invitations.map((invitation) => workspaceInvitation(invitation, shown)),
          ]
        : []
      : [
          ...visible.members.map(organizationMember),
          ...visible.invitations.map(organizationInvitation),
        ]
  const rows = entries.map(({ row, bulk }) => ({
    ...row,
    selectionDisabled: !selectable(bulk),
    selectionDisabledReason: typeof bulk.change === 'string' ? bulk.change : undefined,
  }))

  const chosen = new Set(selectedIds)
  const selected = entries.flatMap(({ bulk }) =>
    chosen.has(bulk.key) && selectable(bulk) ? [bulk] : []
  )
  const removingMembers = selected.flatMap(({ remove }) =>
    typeof remove === 'object' ? [remove] : []
  )
  const removalBlocked =
    removingMembers.length > 0 && removingMembers.length < selected.length
      ? MIXED_REMOVAL_REASON
      : selected
          .map(({ remove }) => remove)
          .find((gate): gate is string => typeof gate === 'string')
  const changeBlocked = selected
    .map(({ change }) => change)
    .find((gate): gate is string => typeof gate === 'string')
  const revokingOnly = removing?.every((target) => target.invite)

  /** The selection clears at once; rows that kept their old role or access are selected again. */
  async function changeSelected(value: string) {
    const changes = selected.flatMap(({ change, current }) =>
      typeof change !== 'string' && current !== value ? [change] : []
    )
    setSelectedIds([])
    const failed = await actions.changeSelection(changes, value)
    if (failed.length) setSelectedIds((current) => [...new Set([...current, ...failed])])
  }

  /** On a partial failure the confirm stays open on whoever is left, with the first reason. */
  async function removeSelected(targets: readonly Selectable[]) {
    const { failed, reason } = await settleEach(targets, ({ remove }) =>
      typeof remove === 'function' ? remove() : Promise.resolve()
    )
    const removed = new Set(
      targets.filter((target) => !failed.includes(target)).map(({ key }) => key)
    )
    setSelectedIds((current) => current.filter((key) => !removed.has(key)))
    if (reason === null) return
    setRemoving(failed)
    throw new Error(
      targets.length === 1
        ? reason
        : `Couldn't remove ${failed.length} of ${targets.length}. ${reason}`
    )
  }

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
          search={
            <SearchField
              variant='quiet'
              label='Search members'
              placeholder='Search members…'
              value={search}
              onValueChange={(next) => {
                setSelectedIds([])
                setSearch(next)
              }}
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
                      onChange: ([next]) => {
                        setSelectedIds([])
                        void setWorkspaceId(next ?? null)
                      },
                    },
                  ]}
                />
              )}
              {canManage && (
                <Button
                  iconLeft='invite'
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
          selection={
            canManage
              ? {
                  selectedIds: selected.map((target) => target.key),
                  onChange: setSelectedIds,
                  rowLabel: (row) => String(row.values.person ?? ''),
                  actions: (
                    <>
                      <Menu
                        label={workspace ? 'Change access' : 'Change role'}
                        icon={null}
                        triggerSize='default'
                        disabled={changeBlocked !== undefined}
                        disabledReason={changeBlocked}
                        actions={(workspace
                          ? WORKSPACE_ROLE_OPTIONS
                          : ORGANIZATION_ROLE_OPTIONS
                        ).map(({ value, label }) => ({
                          id: value,
                          label,
                          onSelect: () => void changeSelected(value),
                        }))}
                      />
                      <Button
                        iconLeft='I105'
                        variant='destructive'
                        disabled={removalBlocked !== undefined}
                        disabledReason={removalBlocked}
                        onClick={() =>
                          removingMembers.length
                            ? setRemoval(removingMembers)
                            : setRemoving(selected)
                        }
                      >
                        Remove access
                      </Button>
                    </>
                  ),
                }
              : undefined
          }
          rows={rows}
        />
      )}

      {members.canLeave && viewerId && (
        <SettingsSection title='Membership'>
          <SettingsRow label='Organization membership' description='Leave this organization'>
            <Button
              iconLeft='I132'
              variant='destructive'
              onClick={() => setRemoval([{ userId: viewerId, isSelf: true }])}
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
      <RemoveMemberModal
        targets={removal}
        onClose={() => setRemoval(null)}
        onRemaining={setRemoval}
      />
      <AlertDialog
        target={removing}
        onClose={() => setRemoving(null)}
        title={removalTitle}
        description={removalDescription}
        confirmLabel={revokingOnly ? 'Revoke' : 'Remove'}
        pendingLabel={revokingOnly ? 'Revoking…' : 'Removing…'}
        onConfirm={removeSelected}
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
