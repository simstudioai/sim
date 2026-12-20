'use client'

import { useState } from 'react'
import { Avatar, ChipDropdown, ChipTag } from '@sim/emcn'
import { ArrowLeft, Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { useRouter } from 'next/navigation'
import type { PermissionType } from '@/components/permissions'
import type { SettingsBackAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isApiClientError } from '@/lib/api/client/errors'
import type {
  OrganizationRoster,
  RosterMember,
  RosterPendingInvitation,
} from '@/lib/api/contracts/organization'
import { useSession } from '@/lib/auth/client'
import { organizationRoutes } from '@/lib/navigation/paths'
import { rosterMemberWorkspaceAccess } from '@/lib/organizations/application/member-roster-schema'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { InviteModal } from '@/app/workspace/[workspaceId]/components/invite-modal'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  WORKSPACE_ROLE_OPTIONS,
  WorkspaceRoleControl,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  useCancelWorkspaceInvitation,
  useResendWorkspaceInvitation,
} from '@/hooks/queries/invitations'
import {
  useCancelInvitation,
  useResendInvitation,
  useUpdateInvitation,
  useWorkspaceRoster,
} from '@/hooks/queries/organization'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const logger = createLogger('WorkspacePeople')

interface WorkspacePeopleProps {
  workspaceId: string
}

/**
 * The people who can open one workspace of the organization, with their role in it, and the
 * invitations offering it. A person opens their member page.
 */
export function WorkspacePeople({ workspaceId }: WorkspacePeopleProps) {
  const { organization, viewer } = useOrganizationContext()
  const { data: session } = useSession()
  const router = useRouter()
  const organizationId = organization.id
  const routes = organizationRoutes(organizationId)
  const [search, setSearch] = useSettingsSearch()
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const roster = useWorkspaceRoster(organizationId, workspaceId, term)
  const [inviting, setInviting] = useState(false)

  const back: SettingsBackAction = {
    text: 'Workspaces',
    icon: ArrowLeft,
    onSelect: () => router.push(routes.settingsSection('workspaces')),
  }

  if (!roster.data) {
    return (
      <SettingsPanel back={back} title='Workspace'>
        {isApiClientError(roster.error) && roster.error.status === 404 ? (
          <SettingsEmptyState variant='inline'>
            This workspace is no longer available.
          </SettingsEmptyState>
        ) : roster.error ? (
          <SettingsQueryErrorState
            error={roster.error}
            fallback='Failed to load workspace'
            isRetrying={roster.isFetching}
            onRetry={() => void roster.refetch()}
            variant='inline'
          />
        ) : (
          <SettingsEmptyState variant='inline'>Loading people...</SettingsEmptyState>
        )}
      </SettingsPanel>
    )
  }

  const { members, pendingInvitations, workspaces } = roster.data
  const workspaceName = workspaces[0]?.name ?? 'Workspace'
  const rowCount = members.length + pendingInvitations.length
  const isComplete = !roster.hasNextPage && term === ''

  return (
    <>
      <SettingsPanel
        back={back}
        title={workspaceName}
        search={{ value: search, onChange: setSearch, placeholder: 'Search people...' }}
        actions={[
          {
            id: 'open-workspace',
            text: 'Open workspace',
            onSelect: () => router.push(`/workspace/${workspaceId}`),
          },
          {
            id: 'invite',
            text: 'Invite',
            icon: Plus,
            variant: 'primary',
            onSelect: () => setInviting(true),
            disabled: !viewer.canInviteMembers,
            tooltip: viewer.canInviteMembers ? undefined : 'Invitations are disabled',
          },
        ]}
      >
        <SettingsSection label={isComplete ? `People (${rowCount})` : 'People'}>
          {rowCount === 0 ? (
            <SettingsEmptyState variant='inline'>
              {term ? `No people matching “${term}”` : 'No one is in this workspace'}
            </SettingsEmptyState>
          ) : (
            <div className={RESOURCE_LIST_STACK}>
              {members.map((member) => (
                <PersonRow
                  key={member.memberId}
                  organizationId={organizationId}
                  workspaceId={workspaceId}
                  member={member}
                  rosterWorkspaces={workspaces}
                  isSelf={member.userId === session?.user?.id}
                  href={routes.member(member.userId)}
                />
              ))}
              {pendingInvitations.map((invitation) => (
                <InvitationRow
                  key={invitation.id}
                  organizationId={organizationId}
                  workspaceId={workspaceId}
                  invitation={invitation}
                />
              ))}
            </div>
          )}
        </SettingsSection>
        <SettingsListPagination {...roster} fallback='Could not load more people' />
      </SettingsPanel>

      <InviteModal
        open={inviting}
        onOpenChange={setInviting}
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        organizationId={organizationId}
        isOrganizationAdmin={viewer.isAdmin}
        canInvite={viewer.canInviteMembers}
      />
    </>
  )
}

interface PersonRowProps {
  organizationId: string
  workspaceId: string
  member: RosterMember
  rosterWorkspaces: OrganizationRoster['workspaces']
  isSelf: boolean
  href: string
}

function PersonRow({
  organizationId,
  workspaceId,
  member,
  rosterWorkspaces,
  isSelf,
  href,
}: PersonRowProps) {
  const access = rosterMemberWorkspaceAccess(member, rosterWorkspaces).find(
    (entry) => entry.workspaceId === workspaceId
  )
  const displayName = member.name || member.email

  return (
    <SettingsResourceRow
      iconVariant='custom'
      icon={<Avatar size='xs' name={displayName} src={member.image} aria-hidden />}
      title={displayName}
      description={member.email}
      href={href}
      prefetch={false}
      clickLabel={`Open ${displayName}`}
      navigable
      badge={
        member.suspendedAt || member.role === 'external' ? (
          <ChipTag variant='gray'>{member.suspendedAt ? 'Deactivated' : 'External'}</ChipTag>
        ) : undefined
      }
      trailing={
        access ? (
          <WorkspaceRoleControl
            organizationId={organizationId}
            userId={member.userId}
            access={access}
            canManage
            isSelf={isSelf}
          />
        ) : undefined
      }
    />
  )
}

interface InvitationRowProps {
  organizationId: string
  workspaceId: string
  invitation: RosterPendingInvitation
}

function InvitationRow({ organizationId, workspaceId, invitation }: InvitationRowProps) {
  const updateInvitation = useUpdateInvitation()
  const resendInvitation = useResendWorkspaceInvitation()
  const withdrawInvitation = useCancelWorkspaceInvitation()
  const resendOrganizationInvitation = useResendInvitation()
  const revokeInvitation = useCancelInvitation()
  const grant = invitation.workspaces.find((entry) => entry.workspaceId === workspaceId)
  const displayName = invitation.inviteeName ?? invitation.email

  return (
    <SettingsResourceRow
      iconVariant='custom'
      icon={<Avatar size='xs' name={displayName} src={invitation.inviteeImage} aria-hidden />}
      title={displayName}
      description={invitation.inviteeName ? invitation.email : undefined}
      badge={
        <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
          {grant ? 'Invite pending' : 'Invite pending · Organization admin'}
        </span>
      }
      trailing={
        grant ? (
          <span className='flex items-center gap-2'>
            <ChipDropdown
              value={grant.permission}
              onChange={(permission) =>
                updateInvitation
                  .mutateAsync({
                    orgId: organizationId,
                    invitationId: invitation.id,
                    grants: [{ workspaceId, permission: permission as PermissionType }],
                  })
                  .catch((error) => logger.error('Failed to update invitation grant', { error }))
              }
              options={WORKSPACE_ROLE_OPTIONS}
              matchTriggerWidth={false}
              aria-label='Invited role'
              disabled={updateInvitation.isPending}
            />
            <RowActionsMenu
              label={`Actions for ${displayName}`}
              actions={[
                {
                  label: 'Resend invite',
                  onSelect: () =>
                    resendInvitation
                      .mutateAsync({ invitationId: invitation.id, workspaceId })
                      .catch((error) => logger.error('Failed to resend invitation', { error })),
                },
                {
                  label: 'Withdraw invite',
                  destructive: true,
                  onSelect: () =>
                    withdrawInvitation
                      .mutateAsync({ invitationId: invitation.id, workspaceId, organizationId })
                      .catch((error) => logger.error('Failed to withdraw invitation', { error })),
                },
              ]}
            />
          </span>
        ) : (
          <RowActionsMenu
            label={`Actions for ${displayName}`}
            actions={[
              {
                label: 'Resend invite',
                onSelect: () =>
                  resendOrganizationInvitation
                    .mutateAsync({ invitationId: invitation.id, orgId: organizationId })
                    .catch((error) => logger.error('Failed to resend invitation', { error })),
              },
              {
                label: 'Revoke invite',
                destructive: true,
                onSelect: () =>
                  revokeInvitation
                    .mutateAsync({ invitationId: invitation.id, orgId: organizationId })
                    .catch((error) => logger.error('Failed to revoke invitation', { error })),
              },
            ]}
          />
        )
      }
    />
  )
}
