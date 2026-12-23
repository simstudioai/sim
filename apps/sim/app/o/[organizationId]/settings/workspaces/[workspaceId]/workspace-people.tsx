'use client'

import { useState } from 'react'
import { Badge, ChipConfirmModal, EmptyLine } from '@sim/emcn'
import { ArrowUpRight, UserPlus } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import type { SettingsAction, SettingsBackAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { isApiClientError, isBlockingQueryError } from '@/lib/api/client/errors'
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
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
import type { RowAction } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  InvitationGrantControl,
  useOrganizationInvitationActions,
  useWorkspaceInvitationActions,
  workspaceAccessRemovalLockReason,
  WorkspaceRoleControl,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useRemoveWorkspaceMember } from '@/hooks/queries/invitations'
import { useWorkspaceRoster } from '@/hooks/queries/organization'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/** Loaded only for an admin who can manage budgets. */
const WorkspaceBudgetSection = dynamic(
  () =>
    import('@/ee/organization-usage/components/workspace-budget-section').then(
      (m) => m.WorkspaceBudgetSection
    ),
  { loading: () => null }
)

interface WorkspacePeopleProps {
  workspaceId: string
}

/**
 * The people who can open one workspace of the organization, with their role in it, and the
 * invitations offering it: the rows and interaction of the workspace's own Teammates list (an
 * inline role, Remove in the ⋯), with each name linking to the person's member page. Changing
 * either is an organization admin's, as on the member page.
 */
export function WorkspacePeople({ workspaceId }: WorkspacePeopleProps) {
  const { organization, viewer, settingsFeatures } = useOrganizationContext()
  const { data: session } = useSession()
  const router = useRouter()
  const organizationId = organization.id
  const routes = organizationRoutes(organizationId)
  const [search, setSearch] = useSettingsSearch()
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const roster = useWorkspaceRoster(organizationId, workspaceId, term)
  const [inviting, setInviting] = useState(false)
  const workspaceInvitationActions = useWorkspaceInvitationActions(organizationId)
  const organizationInvitationActions = useOrganizationInvitationActions(organizationId)
  const removeMember = useRemoveWorkspaceMember()
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null)

  const back: SettingsBackAction = {
    onSelect: () => leaveToSettingsPage(router, routes.settingsSection('workspaces')),
  }

  const peopleSearch = { value: search, onChange: setSearch, placeholder: 'Search people…' }
  const rosterData = isBlockingQueryError(roster) ? undefined : roster.data

  if (!rosterData) {
    const notFound = isApiClientError(roster.error) && roster.error.status === 404
    return (
      <SettingsPanel back={back} title='Workspace' search={notFound ? undefined : peopleSearch}>
        {notFound ? (
          <EmptyLine>Workspace not found</EmptyLine>
        ) : roster.error ? (
          <SettingsQueryErrorState
            error={roster.error}
            fallback="Couldn't load workspace"
            isRetrying={roster.isFetching}
            onRetry={() => void roster.refetch()}
          />
        ) : null}
      </SettingsPanel>
    )
  }

  const { members, pendingInvitations, workspaces } = rosterData
  const workspaceName = workspaces[0]?.name ?? 'Workspace'
  const rowCount = members.length + pendingInvitations.length
  /** Budgets exist only on Sim-hosted plans, and their settings only where Insights is offered. */
  const canManageBudget =
    Boolean(workspaces[0]?.team) && settingsFeatures.hosted && settingsFeatures.hasEnterprisePlan
  const actions: SettingsAction[] = [
    {
      id: 'open-workspace',
      label: 'Open workspace',
      icon: ArrowUpRight,
      onSelect: () => router.push(`/workspace/${workspaceId}`),
    },
    {
      id: 'invite',
      label: 'Invite',
      icon: UserPlus,
      variant: 'primary',
      onSelect: () => setInviting(true),
      disabled: !viewer.canInviteMembers,
      disabledReason: viewer.canInviteMembers ? undefined : 'Invitations are disabled',
    },
  ]

  return (
    <>
      <SettingsPanel back={back} title={workspaceName} search={peopleSearch} actions={actions}>
        {roster.error && (
          <SettingsQueryErrorState
            error={roster.error}
            fallback="Couldn't load workspace"
            isRetrying={roster.isFetching}
            onRetry={() => void roster.refetch()}
          />
        )}
        {canManageBudget && (
          <WorkspaceBudgetSection organizationId={organizationId} workspaceId={workspaceId} />
        )}
        {term && rowCount === 0 ? (
          <EmptyLine>No matching people</EmptyLine>
        ) : (
          <SettingsList title='People' empty='No people yet'>
            {members.map((member) =>
              personRow({
                member,
                organizationId,
                workspaceId,
                rosterWorkspaces: workspaces,
                href: routes.member(member.userId),
                canManage: viewer.isAdmin,
                isSelf: member.userId === session?.user?.id,
                onRemove: () =>
                  setRemoving({ userId: member.userId, name: member.name || member.email }),
              })
            )}
            {pendingInvitations.map((invitation) => {
              const grant = invitation.workspaces.find((entry) => entry.workspaceId === workspaceId)
              return invitationRow({
                organizationId,
                invitation,
                grant,
                actions: grant
                  ? workspaceInvitationActions.actions(invitation.id, workspaceId, invitation.email)
                  : organizationInvitationActions.actions(invitation.id, invitation.email),
              })
            })}
          </SettingsList>
        )}
        <SettingsListPagination {...roster} fallback="Couldn't load more people" />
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
      {workspaceInvitationActions.dialog}
      {organizationInvitationActions.dialog}
      <ChipConfirmModal
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
        title='Remove from workspace'
        text={[
          { text: removing?.name ?? 'This person', bold: true },
          ' loses access to ',
          { text: workspaceName, bold: true },
        ]}
        confirm={{
          label: 'Remove',
          pendingLabel: 'Removing…',
          onClick: () =>
            removing &&
            removeMember.mutateAsync({ userId: removing.userId, workspaceId, organizationId }),
        }}
      />
    </>
  )
}

interface PersonRowOptions {
  member: RosterMember
  organizationId: string
  workspaceId: string
  rosterWorkspaces: OrganizationRoster['workspaces']
  href: string
  canManage: boolean
  isSelf: boolean
  onRemove: () => void
}

/**
 * A person, as on Teammates: their role here inline and Remove in the ⋯, through the same
 * controls and guards as their member page, with the name opening that page. Returns the
 * `ActivityRow` itself so the `SettingsList` renders its rows as a list.
 */
function personRow({
  member,
  organizationId,
  workspaceId,
  rosterWorkspaces,
  href,
  canManage,
  isSelf,
  onRemove,
}: PersonRowOptions) {
  const access = rosterMemberWorkspaceAccess(member, rosterWorkspaces).find(
    (entry) => entry.workspaceId === workspaceId
  )
  const status = member.suspendedAt ? 'Deactivated' : member.role === 'external' ? 'External' : null
  const removalLock = access
    ? workspaceAccessRemovalLockReason(access, member.isTeamWorkspaceAdmin)
    : null

  return (
    <MemberRow
      key={member.memberId}
      name={member.name}
      email={member.email}
      image={member.image}
      badges={status && <Badge>{status}</Badge>}
      role={
        access ? (
          <WorkspaceRoleControl
            organizationId={organizationId}
            userId={member.userId}
            access={access}
            canManage={canManage}
            isSelf={isSelf}
          />
        ) : null
      }
      nameHref={href}
      actions={
        canManage
          ? isSelf || !access
            ? []
            : [
                deleteAction(onRemove, {
                  label: 'Remove',
                  disabled: removalLock !== null,
                  disabledReason: removalLock ?? undefined,
                }),
              ]
          : undefined
      }
    />
  )
}

interface InvitationRowOptions {
  organizationId: string
  invitation: RosterPendingInvitation
  grant: RosterPendingInvitation['workspaces'][number] | undefined
  actions: RowAction[]
}

/** A pending invitation: its grant here, then withdraw or revoke and resend. */
function invitationRow({ organizationId, invitation, grant, actions }: InvitationRowOptions) {
  return (
    <MemberRow
      key={invitation.id}
      name={invitation.inviteeName}
      email={invitation.email}
      image={invitation.inviteeImage}
      status={grant ? 'Invite pending' : 'Invite pending · Organization admin'}
      role={
        grant ? (
          <InvitationGrantControl
            organizationId={organizationId}
            invitationId={invitation.id}
            grant={grant}
            canManage
          />
        ) : null
      }
      actions={actions}
    />
  )
}
