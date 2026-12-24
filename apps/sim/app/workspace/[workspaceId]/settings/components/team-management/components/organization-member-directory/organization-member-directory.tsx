'use client'

import type { ComponentProps } from 'react'
import { Badge, EmptyLine } from '@sim/emcn'
import { isSearchOnlySeat } from '@sim/platform-authz/predicates'
import type {
  OrganizationRoster,
  RosterMember,
  RosterPendingInvitation,
} from '@/lib/api/contracts/organization'
import { countLabel } from '@/lib/core/utils/count-label'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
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
  /** The list's title, only where the page has another section to tell it from. */
  title?: string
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
  title,
}: OrganizationMemberDirectoryProps) {
  const invitationActions = useOrganizationInvitationActions(organizationId)

  const members = roster?.members ?? []
  const invitations = roster?.pendingInvitations ?? []
  const isActiveSearch = query.trim().length > 0
  const hasTeamWorkspaces = roster?.workspaces.some((workspace) => workspace.team) === true

  const renderMemberRow = (member: RosterMember) => {
    const href = memberHref?.(member.userId)
    const searchOnly = isSearchOnlySeat(member.seatClass)
    /** A row that opens the person's page leaves role changes to that page. */
    const roleEditable = canManage && href === undefined
    return (
      <MemberRow
        key={member.memberId}
        name={member.name}
        email={member.email}
        image={member.image}
        badges={
          (member.suspendedAt || searchOnly) && (
            <>
              {member.suspendedAt && <Badge>Deactivated</Badge>}
              {searchOnly && <Badge>Search-only</Badge>}
            </>
          )
        }
        status={canManage && !searchOnly ? describeWorkspaces(member, hasTeamWorkspaces) : null}
        role={
          <OrganizationRoleControl
            organizationId={organizationId}
            member={member}
            canManage={roleEditable}
            isSelf={member.userId === currentUserId}
          />
        }
        href={href}
        reserveActionsLane={canManage && invitations.length > 0}
      />
    )
  }

  const renderInviteRow = (invitation: RosterPendingInvitation) => (
    <MemberRow
      key={`invite-${invitation.id}`}
      name={invitation.inviteeName}
      email={invitation.email}
      image={invitation.inviteeImage}
      status={
        invitation.workspaces.length > 0
          ? `Invite pending · ${describeGrants(invitation.workspaces)}`
          : isSearchOnlySeat(invitation.seatClass)
            ? 'Invite pending · Search-only'
            : 'Invite pending'
      }
      role={
        <InvitationRoleControl
          organizationId={organizationId}
          invitation={invitation}
          canManage={canManage}
        />
      }
      actions={canManage ? invitationActions.actions(invitation.id, invitation.email) : undefined}
    />
  )

  return (
    <>
      {members.length + invitations.length === 0 && isActiveSearch ? (
        <EmptyLine>No matching members</EmptyLine>
      ) : (
        <SettingsList title={title} empty='No members yet'>
          {members.map(renderMemberRow)}
          {invitations.map(renderInviteRow)}
        </SettingsList>
      )}
      <SettingsListPagination {...pagination} fallback="Couldn't load more members" />
      {invitationActions.dialog}
    </>
  )
}
