'use client'

import type { ComponentProps } from 'react'
import { ActivityRow, Avatar, Chip, ChipTag } from '@sim/emcn'
import { isSearchOnlySeat } from '@sim/platform-authz/predicates'
import Link from 'next/link'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import type {
  OrganizationRoster,
  RosterMember,
  RosterPendingInvitation,
} from '@/lib/api/contracts/organization'
import { countLabel } from '@/lib/core/utils/count-label'
import type { RowAction } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import {
  InvitationRoleControl,
  OrganizationRoleControl,
  useOrganizationInvitationActions,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components/role-controls'

/** The workspaces someone was given: none, the one, or how many. */
function describeGrants(workspaces: { workspaceName: string }[]) {
  if (workspaces.length === 0) return 'No workspaces'
  if (workspaces.length === 1) return workspaces[0].workspaceName
  return countLabel(workspaces.length, 'workspace')
}

/** Where someone can work: every team workspace for an owner or admin, plus what they were given. */
function describeWorkspaces(member: RosterMember, hasTeamWorkspaces: boolean) {
  if (!member.isTeamWorkspaceAdmin || !hasTeamWorkspaces) return describeGrants(member.workspaces)
  return member.workspaces.length > 0
    ? `All team workspaces and ${member.workspaces.length} more`
    : 'All team workspaces'
}

interface OrganizationMemberDirectoryProps {
  canManage: boolean
  /** Where a person's page opens, for an admin; their actions live there. Without it rows are read-only. */
  memberHref?: (userId: string) => string
  organizationId: string
  roster: OrganizationRoster | null | undefined
  /** The roster's paging: people arrive a page at a time. */
  pagination: Omit<ComponentProps<typeof SettingsListPagination>, 'fallback'>
  currentUserId: string
  /**
   * The roster filter, owned by the page so it can live in the URL — this
   * component renders the shared `SettingsPanel` search box's results, it does
   * not own the box.
   */
  query: string
}

/**
 * The organization's people, one row per person, then every pending invitation. For an admin a
 * person's row opens their page, where their workspaces, access and removal are managed; for
 * everyone else the rows are read-only and list no workspaces, which the roster only gives admins.
 * The search filters on the server, and the current rows stay until a new search answers.
 */
export function OrganizationMemberDirectory({
  canManage,
  memberHref,
  organizationId,
  roster,
  pagination,
  currentUserId,
  query,
}: OrganizationMemberDirectoryProps) {
  const invitationActions = useOrganizationInvitationActions(organizationId)

  const members = roster?.members ?? []
  const invitations = roster?.pendingInvitations ?? []
  const rowCount = (roster?.memberTotal ?? members.length) + invitations.length
  const isActiveSearch = query.trim().length > 0
  const hasTeamWorkspaces = roster?.workspaces.some((workspace) => workspace.team) === true

  const renderMemberRow = (member: RosterMember) => {
    const displayName = member.name || member.email
    const href = memberHref?.(member.userId)
    /** A row that opens the person's page leaves role changes to that page. */
    const roleEditable = canManage && href === undefined
    const roleControl = (
      <OrganizationRoleControl
        organizationId={organizationId}
        member={member}
        canManage={roleEditable}
        isSelf={member.userId === currentUserId}
      />
    )
    const row = {
      density: 'comfortable' as const,
      leading: <Avatar size='xs' name={displayName} src={member.image} aria-hidden />,
      title: displayName,
      detail: member.email,
      textMetadata: (
        <>
          {member.suspendedAt && <ChipTag variant='gray'>Deactivated</ChipTag>}
          {isSearchOnlySeat(member.seatClass) && <ChipTag variant='gray'>Search-only</ChipTag>}
          {canManage && !isSearchOnlySeat(member.seatClass) && (
            <span className='whitespace-nowrap'>
              {describeWorkspaces(member, hasTeamWorkspaces)}
            </span>
          )}
          {!roleEditable && roleControl}
        </>
      ),
    }
    if (href === undefined)
      return (
        <ActivityRow
          key={member.memberId}
          {...row}
          readOnly
          actions={roleEditable ? roleControl : undefined}
        />
      )
    return (
      <ActivityRow key={member.memberId} {...row} render={<Link href={href} prefetch={false} />} />
    )
  }

  const renderInviteRow = (invitation: RosterPendingInvitation) => {
    const displayName = invitation.inviteeName ?? invitation.email
    const managed = canManage ? invitationActions.actions(invitation.id, invitation.email) : []
    const actions: RowAction[] = [
      ...managed.filter((action) => action.destructive),
      ...managed.filter((action) => !action.destructive),
      { label: 'Copy email', onSelect: () => void navigator.clipboard.writeText(invitation.email) },
    ]

    return (
      <ActivityRow
        key={`invite-${invitation.id}`}
        readOnly
        density='comfortable'
        leading={<Avatar size='xs' name={displayName} src={invitation.inviteeImage} aria-hidden />}
        title={displayName}
        detail={invitation.inviteeName ? invitation.email : undefined}
        textMetadata={
          invitation.workspaces.length > 0
            ? `Invite pending · ${describeGrants(invitation.workspaces)}`
            : isSearchOnlySeat(invitation.seatClass)
              ? 'Invite pending · Search-only'
              : 'Invite pending'
        }
        actions={
          <>
            <InvitationRoleControl
              organizationId={organizationId}
              invitation={invitation}
              canManage={canManage}
            />
            {actions.map((action) => (
              <Chip
                key={action.label}
                className={action.destructive ? DESTRUCTIVE_HOVER_CLASS : undefined}
                disabled={action.disabled}
                onClick={action.onSelect}
              >
                {action.label}
              </Chip>
            ))}
          </>
        }
      />
    )
  }

  return (
    <>
      {members.length + invitations.length === 0 && isActiveSearch ? (
        <SettingsEmptyState variant='inline'>{`No members matching “${query}”`}</SettingsEmptyState>
      ) : (
        <SettingsList title={`Members (${rowCount})`} empty='No members yet'>
          {members.map(renderMemberRow)}
          {invitations.map(renderInviteRow)}
        </SettingsList>
      )}
      <SettingsListPagination {...pagination} fallback='Could not load more members' />
      {invitationActions.dialog}
    </>
  )
}
