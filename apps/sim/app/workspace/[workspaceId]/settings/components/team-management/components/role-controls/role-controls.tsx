'use client'

import { useState } from 'react'
import { Badge, ChipConfirmModal, ChipDropdown } from '@sim/emcn'
import { Send } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole, isSearchOnlySeat } from '@sim/platform-authz/predicates'
import {
  organizationRoleLockReason,
  type OrgRole,
  RoleLockTooltip,
  SEAT_CLASS_LABELS,
  SEAT_CLASS_OPTIONS,
  workspaceMemberRemovalLockReason,
  workspaceRoleLockReason,
} from '@/components/permissions'
import type { RowAction } from '@/components/settings/settings-row-actions'
import { toastError } from '@/lib/api/client/error-toast'
import type {
  RosterMember,
  RosterPendingInvitation,
  RosterWorkspaceAccess,
} from '@/lib/api/contracts/organization'
import { deleteAction, disabledBy } from '@/app/workspace/[workspaceId]/components/row-actions'
import { RoleSelect } from '@/app/workspace/[workspaceId]/settings/components/team-management/components/role-select/role-select'
import {
  useCancelWorkspaceInvitation,
  useResendWorkspaceInvitation,
  useUpdateWorkspacePermissions,
} from '@/hooks/queries/invitations'
import {
  useCancelInvitation,
  useResendInvitation,
  useUpdateInvitation,
  useUpdateOrganizationMember,
} from '@/hooks/queries/organization'

const logger = createLogger('RoleControls')

const ORG_ROLE_OPTIONS = [
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Member' },
] as const

export const WORKSPACE_ROLE_OPTIONS = [
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Write' },
  { value: 'admin', label: 'Admin' },
] as const

const ORG_ROLE_LABEL_OPTIONS = [
  { value: 'owner', label: 'Owner' },
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Member' },
  { value: 'external', label: 'External' },
] as const satisfies ReadonlyArray<{ value: RosterMember['role']; label: string }>

/** Owner and External are shown, never chosen: only an assignable role reaches a mutation. */
function isAssignableOrgRole(role: RosterMember['role']): role is OrgRole {
  return role === 'admin' || role === 'member'
}

interface OrganizationRoleControlProps {
  organizationId: string
  member: Pick<RosterMember, 'userId' | 'role' | 'seatClass' | 'isRoleDirectoryManaged'>
  canManage: boolean
  isSelf: boolean
}

/**
 * A person's organization role: a dropdown an admin can change, or a tag for the owner, an outside
 * collaborator, the viewer themselves, and anyone the viewer cannot manage.
 */
export function OrganizationRoleControl({
  organizationId,
  member,
  canManage,
  isSelf,
}: OrganizationRoleControlProps) {
  const updateMember = useUpdateOrganizationMember()
  const editable = canManage && !isSelf && member.role !== 'owner' && member.role !== 'external'
  const lockReason = editable
    ? (organizationRoleLockReason(member.isRoleDirectoryManaged) ??
      (isSearchOnlySeat(member.seatClass) ? 'Admins need Platform access' : null))
    : null
  return (
    <RoleSelect
      value={member.role}
      options={editable ? ORG_ROLE_OPTIONS : ORG_ROLE_LABEL_OPTIONS}
      editable={editable}
      lockReason={lockReason}
      pending={updateMember.isPending}
      onChange={(role) => {
        if (!isAssignableOrgRole(role)) return
        updateMember
          .mutateAsync({ orgId: organizationId, userId: member.userId, role })
          .catch((error) => logger.error('Failed to update member role', { error }))
      }}
      aria-label='Organization role'
    />
  )
}

interface SeatClassControlProps {
  organizationId: string
  member: Pick<RosterMember, 'userId' | 'name' | 'email' | 'role' | 'seatClass'>
  canManage: boolean
}

/**
 * Whether a member has the whole platform or is Search-only: a dropdown an admin can change, or a
 * tag for everyone else. Making someone Search-only ends their workspace access, so it asks first.
 */
export function SeatClassControl({ organizationId, member, canManage }: SeatClassControlProps) {
  const updateMember = useUpdateOrganizationMember()
  const [isConfirming, setIsConfirming] = useState(false)
  const seatClass = member.seatClass ?? 'platform'
  if (!canManage) return <Badge>{SEAT_CLASS_LABELS[seatClass]}</Badge>

  const isAdmin = isOrgAdminRole(member.role)
  const changeTo = (next: keyof typeof SEAT_CLASS_LABELS) =>
    updateMember.mutate(
      { orgId: organizationId, userId: member.userId, seatClass: next },
      { onSuccess: () => setIsConfirming(false) }
    )
  return (
    <>
      <RoleLockTooltip reason={isAdmin ? 'Admins need Platform access' : null}>
        <ChipDropdown
          value={seatClass}
          onChange={(next) => {
            if (next === seatClass) return
            if (next === 'search') setIsConfirming(true)
            else changeTo('platform')
          }}
          options={SEAT_CLASS_OPTIONS}
          matchTriggerWidth={false}
          aria-label='Access'
          disabled={updateMember.isPending || isAdmin}
        />
      </RoleLockTooltip>
      <ChipConfirmModal
        open={isConfirming}
        onOpenChange={(open) => {
          if (!updateMember.isPending) setIsConfirming(open)
        }}
        title={`Make ${member.name || member.email} Search-only`}
        text='They lose access to every workspace and Meetings, and their seat is freed. Shared work they own moves to the organization owner. Their member workspace is kept and restored if they regain Platform access'
        confirm={{
          label: 'Make Search-only',
          pendingLabel: 'Saving…',
          pending: updateMember.isPending,
          disabled: updateMember.isPending,
          onClick: () => changeTo('search'),
        }}
      />
    </>
  )
}

/**
 * Why a person cannot be removed from one workspace, or `null`: their own member workspace goes
 * with the organization membership, and a derived admin stays until its source changes.
 */
function workspaceAccessRemovalLockReason(
  access: RosterWorkspaceAccess,
  isTeamWorkspaceAdmin: boolean | undefined
): string | null {
  if (access.isOwnMemberWorkspace) {
    return 'This is their member workspace. Remove them from the organization instead'
  }
  return workspaceMemberRemovalLockReason({
    isOrgAdmin: isTeamWorkspaceAdmin === true,
    isBilledAccount: access.isBilledAccount,
  })
}

/** The Remove row action for one workspace access, disabled with the reason when it is locked. */
export function removeWorkspaceAccessAction(
  access: RosterWorkspaceAccess,
  isTeamWorkspaceAdmin: boolean | undefined,
  onRemove: () => void
) {
  return deleteAction(onRemove, {
    label: 'Remove',
    ...disabledBy(workspaceAccessRemovalLockReason(access, isTeamWorkspaceAdmin) ?? undefined),
  })
}

interface WorkspaceRoleControlProps {
  organizationId: string
  userId: string
  access: RosterWorkspaceAccess
  canManage: boolean
  isSelf: boolean
}

/**
 * A person's role in one workspace. Every lock reason has a matching server guard, so a locked
 * control is one the permissions route would have refused; an admin never demotes themselves.
 */
export function WorkspaceRoleControl({
  organizationId,
  userId,
  access,
  canManage,
  isSelf,
}: WorkspaceRoleControlProps) {
  const updatePermissions = useUpdateWorkspacePermissions()
  const lockReason = access.isRetired
    ? 'Retired workspaces are read-only'
    : workspaceRoleLockReason(access.roleSource, { isBilledAccount: access.isBilledAccount })
  const wouldDemoteSelf = isSelf && access.permission === 'admin'

  return (
    <RoleSelect
      value={access.permission}
      options={WORKSPACE_ROLE_OPTIONS}
      editable={canManage && !wouldDemoteSelf}
      lockReason={lockReason}
      pending={updatePermissions.isPending}
      onChange={(permission) =>
        updatePermissions
          .mutateAsync({
            workspaceId: access.workspaceId,
            organizationId,
            updates: [{ userId, permissions: permission }],
          })
          .catch((error) => logger.error('Failed to update workspace permission', { error }))
      }
      aria-label={`Role in ${access.workspaceName}`}
    />
  )
}

interface InvitationRoleControlProps {
  organizationId: string
  invitation: Pick<
    RosterPendingInvitation,
    'id' | 'kind' | 'role' | 'seatClass' | 'membershipIntent'
  >
  canManage: boolean
}

/**
 * The organization role an invitation offers: a dropdown an admin can change, or a tag for an
 * outside collaborator, a workspace-only invitation, and anyone the viewer cannot manage.
 */
export function InvitationRoleControl({
  organizationId,
  invitation,
  canManage,
}: InvitationRoleControlProps) {
  const updateInvitation = useUpdateInvitation()
  const isExternal = invitation.membershipIntent === 'external'
  const role = invitation.role === 'admin' ? 'admin' : 'member'
  return (
    <RoleSelect
      value={isExternal ? 'external' : role}
      options={isExternal ? ORG_ROLE_LABEL_OPTIONS : ORG_ROLE_OPTIONS}
      editable={
        canManage &&
        !isExternal &&
        invitation.kind !== 'workspace' &&
        !isSearchOnlySeat(invitation.seatClass)
      }
      pending={updateInvitation.isPending}
      onChange={(next) => {
        if (!isAssignableOrgRole(next)) return
        updateInvitation
          .mutateAsync({ orgId: organizationId, invitationId: invitation.id, role: next })
          .catch((error) => logger.error('Failed to update invitation role', { error }))
      }}
      aria-label='Invited role'
    />
  )
}

interface InvitationGrantControlProps {
  /** Null for a workspace outside an organization. */
  organizationId: string | null
  invitationId: string
  grant: Pick<RosterWorkspaceAccess, 'workspaceId' | 'permission'>
  canManage: boolean
}

/** The role an invitation offers in one workspace, which its admins can change before it is accepted. */
export function InvitationGrantControl({
  organizationId,
  invitationId,
  grant,
  canManage,
}: InvitationGrantControlProps) {
  const updateInvitation = useUpdateInvitation()
  return (
    <RoleSelect
      value={grant.permission}
      options={WORKSPACE_ROLE_OPTIONS}
      editable={canManage}
      pending={updateInvitation.isPending}
      onChange={(permission) =>
        updateInvitation
          .mutateAsync({
            orgId: organizationId,
            invitationId,
            grants: [{ workspaceId: grant.workspaceId, permission }],
          })
          .catch((error) => logger.error('Failed to update invitation grant', { error }))
      }
      aria-label='Invited role'
    />
  )
}

interface InvitationTarget {
  invitationId: string
  email: string
}

interface InvitationActionsConfig<T extends InvitationTarget> {
  resend: (target: T) => Promise<unknown>
  resending: boolean
  revoke: (target: T) => Promise<unknown>
  /** The confirmation's body: what revoking takes away. */
  consequence: string
}

/** The Resend and Revoke row actions both invitation lists share, plus Revoke's confirm dialog. */
function useInvitationActions<T extends InvitationTarget>({
  resend,
  resending,
  revoke,
  consequence,
}: InvitationActionsConfig<T>) {
  const [pending, setPending] = useState<T | null>(null)
  const actions = (target: T): RowAction[] => [
    {
      label: 'Resend invite',
      icon: Send,
      disabled: resending,
      disabledReason: 'Sending invite',
      onSelect: () =>
        resend(target).catch((error) => {
          logger.error('Failed to resend invitation', { error })
          toastError("Couldn't resend invite", error)
        }),
    },
    deleteAction(() => setPending(target), { label: 'Revoke invite' }),
  ]
  const dialog = (
    <ChipConfirmModal
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null)
      }}
      title={`Revoke ${pending?.email ?? 'invite'}`}
      text={consequence}
      confirm={{
        label: 'Revoke',
        pendingLabel: 'Revoking…',
        onClick: () => pending && revoke(pending),
      }}
    />
  )
  return { actions, dialog }
}

const REVOKED_INVITATION_CONSEQUENCE = 'The link in their email stops working'

/**
 * Resend and revoke for one workspace's grant of an invitation, as row actions, plus the
 * confirm dialog Revoke opens (render `dialog` once beside the list).
 * Revoking here removes only this workspace, not the whole invitation. Every people list
 * of a workspace shares this set; a workspace outside an organization passes `null`.
 */
export function useWorkspaceInvitationActions(organizationId: string | null) {
  const resendInvitation = useResendWorkspaceInvitation()
  const withdrawInvitation = useCancelWorkspaceInvitation()
  const invitationActions = useInvitationActions<InvitationTarget & { workspaceId: string }>({
    resend: ({ invitationId, workspaceId }) =>
      resendInvitation.mutateAsync({ invitationId, workspaceId }),
    resending: resendInvitation.isPending,
    revoke: ({ invitationId, workspaceId }) =>
      withdrawInvitation.mutateAsync({ invitationId, workspaceId, organizationId }),
    consequence: organizationId
      ? "They can't use this invite to join this workspace"
      : REVOKED_INVITATION_CONSEQUENCE,
  })
  return {
    actions: (invitationId: string, workspaceId: string, email: string) =>
      invitationActions.actions({ invitationId, workspaceId, email }),
    dialog: invitationActions.dialog,
  }
}

/**
 * Resend and revoke for an organization invitation, as row actions, plus the confirm dialog
 * Revoke opens (render `dialog` once beside the list).
 */
export function useOrganizationInvitationActions(organizationId: string) {
  const resendInvitation = useResendInvitation()
  const cancelInvitation = useCancelInvitation()
  const invitationActions = useInvitationActions<InvitationTarget>({
    resend: ({ invitationId }) =>
      resendInvitation.mutateAsync({ invitationId, orgId: organizationId }),
    resending: resendInvitation.isPending,
    revoke: ({ invitationId }) =>
      cancelInvitation.mutateAsync({ invitationId, orgId: organizationId }),
    consequence: REVOKED_INVITATION_CONSEQUENCE,
  })
  return {
    actions: (invitationId: string, email: string) =>
      invitationActions.actions({ invitationId, email }),
    dialog: invitationActions.dialog,
  }
}
