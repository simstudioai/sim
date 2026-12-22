'use client'

import { useState } from 'react'
import { ActivityRow, Avatar, Badge, Chip } from '@sim/emcn'
import { ArrowLeft, Plus } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  DESTRUCTIVE_HOVER_CLASS,
  type SettingsAction,
  type SettingsBackAction,
} from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isApiClientError } from '@/lib/api/client/errors'
import type {
  OrganizationRoster,
  RosterMember,
  RosterPendingInvitation,
} from '@/lib/api/contracts/organization'
import { organizationRoutes } from '@/lib/navigation/paths'
import { rosterMemberWorkspaceAccess } from '@/lib/organizations/application/member-roster-schema'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { InviteModal } from '@/app/workspace/[workspaceId]/components/invite-modal'
import type { RowAction } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import {
  InvitationGrantControl,
  useOrganizationInvitationActions,
  useWorkspaceInvitationActions,
  WORKSPACE_ROLE_OPTIONS,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useWorkspaceRoster } from '@/hooks/queries/organization'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/** Loaded only when an admin who can manage budgets opens one. */
const WorkspaceBudgetModal = dynamic(
  () =>
    import('@/ee/organization-usage/components/workspace-budget-modal').then(
      (m) => m.WorkspaceBudgetModal
    ),
  { loading: () => null }
)

interface WorkspacePeopleProps {
  workspaceId: string
}

/**
 * The people who can open one workspace of the organization, with their role in it, and the
 * invitations offering it. A person opens their member page.
 */
export function WorkspacePeople({ workspaceId }: WorkspacePeopleProps) {
  const { organization, viewer, settingsFeatures } = useOrganizationContext()
  const router = useRouter()
  const organizationId = organization.id
  const routes = organizationRoutes(organizationId)
  const [search, setSearch] = useSettingsSearch()
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const roster = useWorkspaceRoster(organizationId, workspaceId, term)
  const [inviting, setInviting] = useState(false)
  const [budgeting, setBudgeting] = useState(false)
  const workspaceInvitationActions = useWorkspaceInvitationActions(organizationId)
  const organizationInvitationActions = useOrganizationInvitationActions(organizationId)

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
  /** Budgets exist only on Sim-hosted plans, and their settings only where Insights is offered. */
  const canManageBudget =
    Boolean(workspaces[0]?.team) && settingsFeatures.hosted && settingsFeatures.hasEnterprisePlan
  const actions: SettingsAction[] = [
    {
      id: 'open-workspace',
      text: 'Open workspace',
      onSelect: () => router.push(`/workspace/${workspaceId}`),
    },
    ...(canManageBudget
      ? [{ id: 'manage-budget', text: 'Manage budget', onSelect: () => setBudgeting(true) }]
      : []),
    {
      id: 'invite',
      text: 'Invite',
      icon: Plus,
      variant: 'primary',
      onSelect: () => setInviting(true),
      disabled: !viewer.canInviteMembers,
      tooltip: viewer.canInviteMembers ? undefined : 'Invitations are disabled',
    },
  ]

  return (
    <>
      <SettingsPanel
        back={back}
        title={workspaceName}
        search={{ value: search, onChange: setSearch, placeholder: 'Search people...' }}
        actions={actions}
      >
        {term && rowCount === 0 ? (
          <SettingsEmptyState variant='inline'>No people matching “{term}”</SettingsEmptyState>
        ) : (
          <SettingsList
            title={isComplete ? `People (${rowCount})` : 'People'}
            empty='No one is in this workspace'
          >
            {members.map((member) =>
              personRow({
                member,
                workspaceId,
                rosterWorkspaces: workspaces,
                href: routes.member(member.userId),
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
      {workspaceInvitationActions.dialog}
      {organizationInvitationActions.dialog}
      {budgeting && (
        <WorkspaceBudgetModal
          open
          onOpenChange={() => setBudgeting(false)}
          organizationId={organizationId}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          teamWorkspace
        />
      )}
    </>
  )
}

const WORKSPACE_ROLE_LABELS = Object.fromEntries(
  WORKSPACE_ROLE_OPTIONS.map((option) => [option.value, option.label])
)

interface PersonRowOptions {
  member: RosterMember
  workspaceId: string
  rosterWorkspaces: OrganizationRoster['workspaces']
  href: string
}

/**
 * A person, opening their member page, where their role here is changed. Returns the
 * `ActivityRow` itself so the `SettingsList` renders its rows as a list.
 */
function personRow({ member, workspaceId, rosterWorkspaces, href }: PersonRowOptions) {
  const access = rosterMemberWorkspaceAccess(member, rosterWorkspaces).find(
    (entry) => entry.workspaceId === workspaceId
  )
  const displayName = member.name || member.email
  const status = member.suspendedAt ? 'Deactivated' : member.role === 'external' ? 'External' : null

  return (
    <ActivityRow
      key={member.memberId}
      density='comfortable'
      leading={<Avatar size='xs' name={displayName} src={member.image} aria-hidden />}
      title={displayName}
      detail={member.email}
      textMetadata={
        status || access ? (
          <>
            {status && <Badge>{status}</Badge>}
            {access && WORKSPACE_ROLE_LABELS[access.permission]}
          </>
        ) : undefined
      }
      render={<Link href={href} prefetch={false} />}
    />
  )
}

interface InvitationRowOptions {
  organizationId: string
  invitation: RosterPendingInvitation
  grant: RosterPendingInvitation['workspaces'][number] | undefined
  actions: RowAction[]
}

/** A pending invitation: its grant here, then withdraw or revoke on the left and resend. */
function invitationRow({ organizationId, invitation, grant, actions }: InvitationRowOptions) {
  const displayName = invitation.inviteeName ?? invitation.email
  const ordered = [
    ...actions.filter((action) => action.destructive),
    ...actions.filter((action) => !action.destructive),
  ]

  return (
    <ActivityRow
      key={invitation.id}
      readOnly
      density='comfortable'
      leading={<Avatar size='xs' name={displayName} src={invitation.inviteeImage} aria-hidden />}
      title={displayName}
      detail={invitation.inviteeName ? invitation.email : undefined}
      textMetadata={grant ? 'Invite pending' : 'Invite pending · Organization admin'}
      actions={
        <>
          {ordered.map((action) => (
            <Chip
              key={action.label}
              disabled={action.disabled}
              onClick={action.onSelect}
              className={action.destructive ? DESTRUCTIVE_HOVER_CLASS : undefined}
            >
              {action.label}
            </Chip>
          ))}
          {grant && (
            <InvitationGrantControl
              organizationId={organizationId}
              invitationId={invitation.id}
              grant={grant}
              canManage
            />
          )}
        </>
      }
    />
  )
}
