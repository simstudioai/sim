'use client'

import { type ComponentProps, useMemo, useState } from 'react'
import { toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import type {
  OrganizationRoster,
  RosterMember,
  RosterPendingInvitation,
  RosterWorkspaceAccess,
} from '@/lib/api/contracts/organization'
import { rosterMemberWorkspaceAccess } from '@/lib/organizations/application/member-roster-schema'
import type { Member } from '@/lib/workspaces/organization'
import {
  ManageCreditsModal,
  type ManageCreditsTarget,
} from '@/app/workspace/[workspaceId]/settings/components/manage-credits-modal'
import {
  MemberRow,
  MemberSection,
} from '@/app/workspace/[workspaceId]/settings/components/member-list'
import {
  type RowAction,
  RowActionsMenu,
} from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import {
  InvitationGrantControl,
  InvitationRoleControl,
  OrganizationRoleControl,
  useOrganizationInvitationActions,
  useWorkspaceInvitationActions,
  WorkspaceRoleControl,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components/role-controls'
import { useRemoveWorkspaceMember } from '@/hooks/queries/invitations'

const logger = createLogger('OrganizationMemberLists')

function copyToClipboard(text: string) {
  void navigator.clipboard.writeText(text)
}

function buildActionsMenu(actions: RowAction[]) {
  return <RowActionsMenu label='Member actions' actions={actions} />
}

interface OrganizationMemberListsProps {
  canManage: boolean
  organizationId: string
  roster: OrganizationRoster | null | undefined
  /** The roster's paging: people arrive a page at a time, and every section fills in as they do. */
  pagination: Omit<ComponentProps<typeof SettingsListPagination>, 'fallback'>
  currentUserId: string
  /**
   * The roster filter, owned by the page so it can live in the URL — this
   * component renders the shared `SettingsPanel` search box's results, it does
   * not own the box.
   */
  query: string
  onRemoveMember: (member: Member) => void
  onTransferOwnership?: () => void
}

/**
 * Renders the organization roster as Teammates-style sections: an org-level
 * "Members" section followed by one section per workspace, each listing that
 * workspace's members and pending grants. A single search box filters every section on the
 * server, and the current rows stay until a new search answers; sections with no matches
 * collapse while a search is active. A workspace section counts its people only once every
 * page has loaded and no search is narrowing it.
 */
export function OrganizationMemberLists({
  canManage,
  organizationId,
  roster,
  pagination,
  currentUserId,
  query,
  onRemoveMember,
  onTransferOwnership,
}: OrganizationMemberListsProps) {
  const [creditsTarget, setCreditsTarget] = useState<ManageCreditsTarget | null>(null)

  const removeWorkspaceMember = useRemoveWorkspaceMember()
  const organizationInvitationActions = useOrganizationInvitationActions(organizationId)
  const workspaceInvitationActions = useWorkspaceInvitationActions(organizationId)

  const members = useMemo(() => roster?.members ?? [], [roster])
  const pendingInvitations = useMemo(() => roster?.pendingInvitations ?? [], [roster])
  const workspaces = useMemo(() => roster?.workspaces ?? [], [roster])

  const isActiveSearch = query.trim().length > 0

  const renderOrgMemberRow = (member: RosterMember) => {
    const isSelf = member.userId === currentUserId
    const isOwner = member.role === 'owner'
    const canRemove = canManage && !isSelf && !isOwner

    return (
      <MemberRow
        key={`org-member-${member.memberId}`}
        name={member.name}
        email={member.email}
        image={member.image}
        status={
          member.suspendedAt
            ? 'Deactivated by your directory'
            : `Joined ${formatDate(new Date(member.createdAt))}`
        }
        roleControl={
          <OrganizationRoleControl
            organizationId={organizationId}
            member={member}
            canManage={canManage}
            isSelf={isSelf}
          />
        }
        menu={buildActionsMenu([
          { label: 'Copy email', onSelect: () => copyToClipboard(member.email) },
          ...(canManage
            ? [
                {
                  label: 'Manage credits',
                  onSelect: () =>
                    setCreditsTarget({
                      userId: member.userId,
                      name: member.name,
                      email: member.email,
                    }),
                },
              ]
            : []),
          ...(canRemove
            ? [
                {
                  label: 'Remove',
                  destructive: true,
                  onSelect: () =>
                    onRemoveMember({
                      id: member.memberId,
                      role: member.role,
                      user: {
                        id: member.userId,
                        name: member.name,
                        email: member.email,
                        image: member.image,
                      },
                    }),
                },
              ]
            : []),
          ...(isSelf && isOwner && onTransferOwnership
            ? [{ label: 'Transfer ownership', onSelect: () => onTransferOwnership() }]
            : []),
        ])}
      />
    )
  }

  const renderInviteRow = (
    invitation: RosterPendingInvitation,
    keyPrefix: string,
    roleControl: React.ReactNode,
    manageActions: RowAction[]
  ) => (
    <MemberRow
      key={`${keyPrefix}-${invitation.id}`}
      name={invitation.inviteeName ?? invitation.email}
      email={invitation.email}
      image={invitation.inviteeImage}
      status='Invite pending'
      roleControl={roleControl}
      menu={buildActionsMenu([
        { label: 'Copy email', onSelect: () => copyToClipboard(invitation.email) },
        ...(canManage ? manageActions : []),
      ])}
    />
  )

  const renderOrgInviteRow = (invitation: RosterPendingInvitation) =>
    renderInviteRow(
      invitation,
      'org-invite',
      <InvitationRoleControl
        organizationId={organizationId}
        invitation={invitation}
        canManage={canManage}
      />,
      organizationInvitationActions(invitation.id)
    )

  const renderWorkspaceMemberRow = (
    member: RosterMember,
    workspaceId: string,
    access: RosterWorkspaceAccess
  ) => {
    const isSelf = member.userId === currentUserId
    const canRemoveFromWorkspace = canManage && !isOrgAdminRole(member.role) && !isSelf

    return (
      <MemberRow
        key={`ws-${workspaceId}-member-${member.memberId}`}
        name={member.name}
        email={member.email}
        image={member.image}
        status={
          member.suspendedAt
            ? 'Deactivated by your directory'
            : `Joined ${formatDate(new Date(member.createdAt))}`
        }
        roleControl={
          <WorkspaceRoleControl
            organizationId={organizationId}
            userId={member.userId}
            access={access}
            canManage={canManage}
            isSelf={isSelf}
          />
        }
        menu={buildActionsMenu([
          { label: 'Copy email', onSelect: () => copyToClipboard(member.email) },
          ...(canRemoveFromWorkspace
            ? [
                {
                  label: 'Remove from workspace',
                  destructive: true,
                  onSelect: () =>
                    removeWorkspaceMember
                      .mutateAsync({ userId: member.userId, workspaceId, organizationId })
                      .catch((error) => {
                        logger.error('Failed to remove workspace member', { error })
                        toast.error("Couldn't remove member", {
                          description: getErrorMessage(error, 'Please try again in a moment.'),
                        })
                      }),
                },
              ]
            : []),
        ])}
      />
    )
  }

  const renderWorkspaceInviteRow = (
    invitation: RosterPendingInvitation,
    workspaceId: string,
    access: RosterWorkspaceAccess
  ) => {
    const roleControl = (
      <InvitationGrantControl
        organizationId={organizationId}
        invitationId={invitation.id}
        grant={access}
        canManage={canManage}
      />
    )
    return renderInviteRow(
      invitation,
      `ws-${workspaceId}-invite`,
      roleControl,
      workspaceInvitationActions(invitation.id, workspaceId)
    )
  }

  const orgPending = pendingInvitations.filter((inv) => inv.kind === 'organization')
  const orgRowCount = (roster?.memberTotal ?? members.length) + orgPending.length
  const hasOrgMatches = members.length + orgPending.length > 0
  const showMembersSection = !isActiveSearch || hasOrgMatches

  /**
   * Group each workspace's members and pending invites once per roster change.
   * Indexed by a single pass over the roster rather than a `.find` per
   * workspace × member — that inner scan made this O(workspaces × members ×
   * access-entries). Members are appended in roster order, so each group keeps
   * the same ordering the per-workspace scan produced.
   */
  const workspaceGroups = useMemo(() => {
    const membersByWorkspace = new Map<
      string,
      { member: RosterMember; access: RosterWorkspaceAccess }[]
    >()
    for (const member of members) {
      const seen = new Set<string>()
      for (const access of rosterMemberWorkspaceAccess(member, workspaces)) {
        if (seen.has(access.workspaceId)) continue
        seen.add(access.workspaceId)
        const entries = membersByWorkspace.get(access.workspaceId)
        if (entries) entries.push({ member, access })
        else membersByWorkspace.set(access.workspaceId, [{ member, access }])
      }
    }

    const invitesByWorkspace = new Map<
      string,
      { invitation: RosterPendingInvitation; access: RosterWorkspaceAccess }[]
    >()
    for (const invitation of pendingInvitations) {
      const seen = new Set<string>()
      for (const access of invitation.workspaces) {
        if (seen.has(access.workspaceId)) continue
        seen.add(access.workspaceId)
        const entries = invitesByWorkspace.get(access.workspaceId)
        if (entries) entries.push({ invitation, access })
        else invitesByWorkspace.set(access.workspaceId, [{ invitation, access }])
      }
    }

    return workspaces.map((workspace) => ({
      workspace,
      workspaceMembers: membersByWorkspace.get(workspace.id) ?? [],
      workspaceInvites: invitesByWorkspace.get(workspace.id) ?? [],
    }))
  }, [workspaces, members, pendingInvitations])

  return (
    <>
      {showMembersSection && (
        <MemberSection
          label={`Members (${orgRowCount})`}
          isEmpty={members.length + orgPending.length === 0}
          emptyText={isActiveSearch ? `No members matching “${query}”` : 'No members yet'}
        >
          {members.map(renderOrgMemberRow)}
          {orgPending.map(renderOrgInviteRow)}
        </MemberSection>
      )}
      <SettingsListPagination {...pagination} fallback='Could not load more members' />

      {workspaceGroups.map(({ workspace, workspaceMembers, workspaceInvites }) => {
        const totalCount = workspaceMembers.length + workspaceInvites.length
        if (isActiveSearch && totalCount === 0) return null
        const isCountComplete = !pagination.hasNextPage && !isActiveSearch

        return (
          <MemberSection
            key={`workspace-${workspace.id}`}
            label={isCountComplete ? `${workspace.name} (${totalCount})` : workspace.name}
            isEmpty={totalCount === 0}
            emptyText={
              isActiveSearch
                ? `No members matching “${query}”`
                : pagination.hasNextPage
                  ? 'Load more members to see who has access'
                  : 'No members in this workspace'
            }
          >
            {workspaceMembers.map(({ member, access }) =>
              renderWorkspaceMemberRow(member, workspace.id, access)
            )}
            {workspaceInvites.map(({ invitation, access }) =>
              renderWorkspaceInviteRow(invitation, workspace.id, access)
            )}
          </MemberSection>
        )
      })}

      {canManage && (
        <ManageCreditsModal
          key={creditsTarget?.userId ?? 'none'}
          open={creditsTarget !== null}
          onOpenChange={(open) => {
            if (!open) setCreditsTarget(null)
          }}
          organizationId={organizationId}
          member={creditsTarget}
        />
      )}
    </>
  )
}
