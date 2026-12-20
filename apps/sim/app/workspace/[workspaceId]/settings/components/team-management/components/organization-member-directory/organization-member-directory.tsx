'use client'

import type { ComponentProps } from 'react'
import { Avatar, ChipDropdown, ChipTag } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import type { OrgRole } from '@/components/permissions'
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
  ORG_ROLE_OPTIONS,
  OrganizationRoleControl,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components/role-controls'
import {
  useCancelInvitation,
  useResendInvitation,
  useUpdateInvitation,
} from '@/hooks/queries/organization'

const logger = createLogger('OrganizationMemberDirectory')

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
  /** Where a person's page opens; their actions live there. */
  memberHref: (userId: string) => string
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
 * The organization's people for its admins, one row per person, then every pending invitation. A
 * person's row opens their page, where their workspaces, access and removal are managed. The
 * search filters on the server, and the current rows stay until a new search answers.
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
  const updateInvitation = useUpdateInvitation()
  const cancelInvitation = useCancelInvitation()
  const resendInvitation = useResendInvitation()

  const members = roster?.members ?? []
  const invitations = roster?.pendingInvitations ?? []
  const rowCount = (roster?.memberTotal ?? members.length) + invitations.length
  const isActiveSearch = query.trim().length > 0
  const hasTeamWorkspaces = roster?.workspaces.some((workspace) => workspace.team) === true

  const renderMemberRow = (member: RosterMember) => {
    const displayName = member.name || member.email
    return (
      <SettingsResourceRow
        key={member.memberId}
        iconVariant='custom'
        icon={<Avatar size='xs' name={displayName} src={member.image} aria-hidden />}
        title={displayName}
        description={member.email}
        href={memberHref(member.userId)}
        prefetch={false}
        clickLabel={`Open ${displayName}`}
        navigable
        badge={
          <span className='flex items-center gap-2'>
            {member.suspendedAt && <ChipTag variant='gray'>Deactivated</ChipTag>}
            <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
              {describeWorkspaces(member, hasTeamWorkspaces)}
            </span>
          </span>
        }
        trailing={
          <OrganizationRoleControl
            organizationId={organizationId}
            member={member}
            canManage={canManage}
            isSelf={member.userId === currentUserId}
          />
        }
      />
    )
  }

  const renderInviteRow = (invitation: RosterPendingInvitation) => {
    const isExternal = invitation.membershipIntent === 'external'
    const displayName = invitation.inviteeName ?? invitation.email
    const actions: RowAction[] = [
      { label: 'Copy email', onSelect: () => void navigator.clipboard.writeText(invitation.email) },
      ...(canManage
        ? [
            {
              label: 'Resend invite',
              onSelect: () =>
                resendInvitation
                  .mutateAsync({ invitationId: invitation.id, orgId: organizationId })
                  .catch((error) => logger.error('Failed to resend invitation', { error })),
            },
            {
              label: 'Revoke invite',
              destructive: true,
              onSelect: () =>
                cancelInvitation
                  .mutateAsync({ invitationId: invitation.id, orgId: organizationId })
                  .catch((error) => logger.error('Failed to revoke invitation', { error })),
            },
          ]
        : []),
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
              : 'Invite pending'}
          </span>
        }
        trailing={
          <span className='flex items-center gap-2'>
            {isExternal || invitation.kind === 'workspace' || !canManage ? (
              <ChipTag variant='mono'>
                {isExternal ? 'External' : invitation.role === 'admin' ? 'Admin' : 'Member'}
              </ChipTag>
            ) : (
              <ChipDropdown
                value={invitation.role === 'admin' ? 'admin' : 'member'}
                onChange={(role) =>
                  updateInvitation
                    .mutateAsync({
                      orgId: organizationId,
                      invitationId: invitation.id,
                      role: role as OrgRole,
                    })
                    .catch((error) => logger.error('Failed to update invitation role', { error }))
                }
                options={ORG_ROLE_OPTIONS}
                matchTriggerWidth={false}
                aria-label='Invited role'
                disabled={updateInvitation.isPending}
              />
            )}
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
