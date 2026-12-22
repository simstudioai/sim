'use client'

import type { ComponentProps } from 'react'
import { Avatar, ChipTag } from '@sim/emcn'
import { isSearchOnlySeat } from '@sim/platform-authz/predicates'
import type {
  OrganizationRoster,
  RosterMember,
  RosterPendingInvitation,
} from '@/lib/api/contracts/organization'
import { countLabel } from '@/lib/core/utils/count-label'
import {
  type RowAction,
  RowActionsMenu,
} from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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
    const row = {
      iconVariant: 'custom' as const,
      icon: <Avatar size='xs' name={displayName} src={member.image} aria-hidden />,
      title: displayName,
      description: member.email,
      badge: (
        <span className='flex items-center gap-2'>
          {member.suspendedAt && <ChipTag variant='gray'>Deactivated</ChipTag>}
          {isSearchOnlySeat(member.seatClass) && <ChipTag variant='gray'>Search-only</ChipTag>}
          {canManage && !isSearchOnlySeat(member.seatClass) && (
            <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
              {describeWorkspaces(member, hasTeamWorkspaces)}
            </span>
          )}
        </span>
      ),
      trailing: (
        <OrganizationRoleControl
          organizationId={organizationId}
          member={member}
          canManage={canManage}
          isSelf={member.userId === currentUserId}
        />
      ),
    }
    if (!memberHref) return <SettingsResourceRow key={member.memberId} {...row} />
    return (
      <SettingsResourceRow
        key={member.memberId}
        {...row}
        href={memberHref(member.userId)}
        prefetch={false}
        clickLabel={`Open ${displayName}`}
        navigable
      />
    )
  }

  const renderInviteRow = (invitation: RosterPendingInvitation) => {
    const displayName = invitation.inviteeName ?? invitation.email
    const actions: RowAction[] = [
      { label: 'Copy email', onSelect: () => void navigator.clipboard.writeText(invitation.email) },
      ...(canManage ? invitationActions(invitation.id) : []),
    ]

    return (
      <SettingsResourceRow
        key={`invite-${invitation.id}`}
        iconVariant='custom'
        icon={<Avatar size='xs' name={displayName} src={invitation.inviteeImage} aria-hidden />}
        title={displayName}
        description={invitation.inviteeName ? invitation.email : undefined}
        badge={
          <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
            {invitation.workspaces.length > 0
              ? `Invite pending · ${describeGrants(invitation.workspaces)}`
              : isSearchOnlySeat(invitation.seatClass)
                ? 'Invite pending · Search-only'
                : 'Invite pending'}
          </span>
        }
        trailing={
          <span className='flex items-center gap-2'>
            <InvitationRoleControl
              organizationId={organizationId}
              invitation={invitation}
              canManage={canManage}
            />
            <RowActionsMenu label={`Actions for ${displayName}`} actions={actions} />
          </span>
        }
      />
    )
  }

  return (
    <>
      <SettingsSection label={`Members (${rowCount})`}>
        {members.length + invitations.length === 0 ? (
          <SettingsEmptyState variant='inline'>
            {isActiveSearch ? `No members matching “${query}”` : 'No members yet'}
          </SettingsEmptyState>
        ) : (
          <div className={RESOURCE_LIST_STACK}>
            {members.map(renderMemberRow)}
            {invitations.map(renderInviteRow)}
          </div>
        )}
      </SettingsSection>
      <SettingsListPagination {...pagination} fallback='Could not load more members' />
    </>
  )
}
