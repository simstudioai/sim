'use client'

import { useState } from 'react'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import type { OrganizationRoster } from '@/lib/api/contracts/organization'
import { useSession } from '@/lib/auth/client'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { buildInviteFailureMessage } from '@/lib/invitations/error-messages'
import { quickValidateEmail } from '@/lib/messaging/email/validation'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import {
  type PlatformOrganization,
  surfaceHref,
} from '@/app/(product)/_lib/data/organization-model'
import { useOpenMemberWorkspace } from '@/app/(product)/_lib/data/organization-workspaces'
import { openAcrossOrganizations } from '@/app/(product)/_lib/data/session'
import { useFixtureSettings } from '@/app/(product)/_lib/data/settings-providers'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import {
  inviteSeatHint,
  isAssignableOrganizationRole,
  isWorkspacePermission,
  settleEach,
  toRosterModel,
  toSeatsModel,
  type WorkspacePermission,
} from '@/app/(product)/_lib/shared/members'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { reportFailure } from '@/app/(product)/_lib/shared/report-failure'
import {
  useRemoveWorkspaceMember,
  useSendWorkspaceInvitations,
  useUpdateWorkspacePermissions,
} from '@/hooks/queries/invitations'
import {
  useCancelInvitation,
  useMemberRemovalImpacts,
  useOrganizationDefaultMemberUsageLimit,
  useOrganizationMemberUsageLimit,
  useOrganizationRoster,
  useRemoveMember,
  useResendInvitation,
  useTransferOwnership,
  useUpdateInvitation,
  useUpdateOrganizationDefaultMemberUsageLimit,
  useUpdateOrganizationMemberRole,
  useUpdateOrganizationMemberUsageLimit,
} from '@/hooks/queries/organization'
import { useOrganizationPlanSeats } from '@/hooks/queries/organization-plan-seats'
import { useOpenBillingPortal } from '@/hooks/queries/subscription'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

export type SettingsRoster = OrganizationRoster

/** A selected row's role or access change, for the selection's Change role and Change access. */
export type SelectionChange =
  | { key: string; kind: 'member'; userId: string }
  | { key: string; kind: 'invitation'; invitationId: string }
  | { key: string; kind: 'workspace-member'; userId: string; workspaceId: string }
  | { key: string; kind: 'workspace-invitation'; invitationId: string; workspaceId: string }

type WorkspaceMemberChange = Extract<SelectionChange, { kind: 'workspace-member' }>
type SingleChange = Exclude<SelectionChange, WorkspaceMemberChange>

/**
 * The viewer's standing and the roster's rows. The role comes from the viewer's own roster row and
 * falls back to the server-read surface; Better Auth's organization read caps its member list and
 * can omit or lag the caller, so it is never consulted.
 */
export function useMembers(organization: PlatformOrganization) {
  const organizationId = organization.organization.id
  const { hosted, billingEnabled } = organization.deployment
  const { data: session } = useSession()
  const viewerId = session?.user?.id
  const roster = useOrganizationRoster(organizationId)
  const role =
    roster.data?.members.find((member) => member.userId === viewerId)?.role ??
    organization.viewer.role
  const canManage = isOrgAdminRole(role)
  const seats = useOrganizationPlanSeats(organizationId, { enabled: billingEnabled && canManage })
  const updateRole = useUpdateOrganizationMemberRole()
  const updateInvitation = useUpdateInvitation()
  const updatePermissions = useUpdateWorkspacePermissions()
  const removeFromWorkspace = useRemoveWorkspaceMember()
  const cancelInvitation = useCancelInvitation()
  const resendInvitation = useResendInvitation()
  const openMemberWorkspace = useOpenMemberWorkspace(organizationId)

  /** One row's change, rejecting on failure; a value the row cannot hold changes nothing. */
  const changeOne = (change: SingleChange, value: string): Promise<unknown> => {
    if (change.kind === 'workspace-invitation')
      return isWorkspacePermission(value)
        ? updateInvitation.mutateAsync({
            orgId: organizationId,
            invitationId: change.invitationId,
            grants: [{ workspaceId: change.workspaceId, permission: value }],
          })
        : Promise.resolve()
    if (!isAssignableOrganizationRole(value)) return Promise.resolve()
    return change.kind === 'member'
      ? updateRole.mutateAsync({ orgId: organizationId, userId: change.userId, role: value })
      : updateInvitation.mutateAsync({
          orgId: organizationId,
          invitationId: change.invitationId,
          role: value,
        })
  }

  return {
    viewerId,
    canManage,
    /** Opens a member's member workspace; absent unless some member workspace is active. */
    openMemberWorkspace: organization.organization.hasActiveMemberWorkspaces
      ? (row: { userId: string; name: string; email: string }) =>
          void openMemberWorkspace({ userId: row.userId, name: row.name || row.email })
      : undefined,
    canLeave: Boolean(viewerId) && role !== 'owner',
    canInvite: canManage && organization.viewer.canInviteMembers,
    roster: {
      status: roster.status,
      model: roster.data
        ? toRosterModel(roster.data, { userId: viewerId, canManage, hosted })
        : undefined,
      error: roster.error,
      retrying: roster.isFetching,
      retry: () => void roster.refetch(),
    },
    seats: {
      visible: billingEnabled && canManage,
      status: seats.status,
      model: seats.data ? toSeatsModel(seats.data.data) : undefined,
      hasPaidSubscription: Boolean(seats.data?.data.subscriptionPlan),
      error: seats.error,
      retrying: seats.isFetching,
      retry: () => void seats.refetch(),
    },
    actions: {
      rolePending: updateRole.isPending,
      invitationPending: updateInvitation.isPending,
      permissionPending: updatePermissions.isPending,
      changeRole: (userId: string, next: 'admin' | 'member') =>
        reportFailure(
          updateRole.mutateAsync({ orgId: organizationId, userId, role: next }),
          "Couldn't change the role"
        ),
      changeInvitationRole: (invitationId: string, next: 'admin' | 'member') =>
        reportFailure(
          updateInvitation.mutateAsync({ orgId: organizationId, invitationId, role: next }),
          "Couldn't change the invitation"
        ),
      changeInvitationPermission: (
        invitationId: string,
        workspaceId: string,
        permission: WorkspacePermission
      ) =>
        reportFailure(
          updateInvitation.mutateAsync({
            orgId: organizationId,
            invitationId,
            grants: [{ workspaceId, permission }],
          }),
          "Couldn't change the invitation"
        ),
      /** The mutation raises its own failure toast, with the server's reason. */
      changePermission: (userId: string, workspaceId: string, permissions: WorkspacePermission) =>
        updatePermissions.mutate({
          workspaceId,
          organizationId,
          updates: [{ userId, permissions }],
        }),
      /**
       * Gives every selected row `value` and resolves with the keys of the rows that kept their old
       * one. A workspace's members change in one request, whose mutation reports its own failure;
       * the other rows change a few at a time under one failure toast.
       */
      changeSelection: async (changes: readonly SelectionChange[], value: string) => {
        const members = changes.filter(
          (change): change is WorkspaceMemberChange => change.kind === 'workspace-member'
        )
        const singles = changes.filter(
          (change): change is SingleChange => change.kind !== 'workspace-member'
        )
        const workspaces = [...new Set(members.map(({ workspaceId }) => workspaceId))]
        const batches = await settleEach(workspaces, (workspaceId) =>
          isWorkspacePermission(value)
            ? updatePermissions.mutateAsync({
                workspaceId,
                organizationId,
                updates: members.flatMap((member) =>
                  member.workspaceId === workspaceId
                    ? [{ userId: member.userId, permissions: value }]
                    : []
                ),
              })
            : Promise.resolve()
        )
        const rows = await settleEach(singles, (change) => changeOne(change, value))
        if (rows.reason !== null) {
          const subject = singles[0].kind === 'workspace-invitation' ? 'access' : 'the role'
          toast.error(
            singles.length === 1
              ? `Couldn't change ${subject}`
              : `Couldn't change ${subject} for ${rows.failed.length} of ${singles.length}`,
            { description: rows.reason }
          )
        }
        return [
          ...members.filter(({ workspaceId }) => batches.failed.includes(workspaceId)),
          ...rows.failed,
        ].map(({ key }) => key)
      },
      /** Rejects on failure, for the confirm that asked to show it. */
      removeFromWorkspace: (userId: string, workspaceId: string) =>
        removeFromWorkspace.mutateAsync({ userId, workspaceId, organizationId }),
      resendInvitation: (invitationId: string) =>
        reportFailure(
          resendInvitation
            .mutateAsync({ invitationId, orgId: organizationId })
            .then(() => toast.success('Invite sent')),
          "Couldn't resend the invite"
        ),
      /** Rejects on failure, for the confirm that asked to show it. */
      revokeInvitation: (invitationId: string) =>
        cancelInvitation.mutateAsync({ invitationId, orgId: organizationId }),
    },
  }
}

export type MembersActions = ReturnType<typeof useMembers>['actions']

export function useMemberSearch() {
  const [search, setSearch] = useQueryState('search', {
    defaultValue: '',
    history: 'replace',
    clearOnDefault: true,
  })
  const write = useDebouncedSearchSetter((value, options) => setSearch(value, options))
  return { search, setSearch: write }
}

/** The workspace the roster is narrowed to, in the URL; none lists the organization's members. */
export function useMemberWorkspace() {
  const [workspaceId, setWorkspaceId] = useQueryState('workspace', { history: 'replace' })
  return { workspaceId, setWorkspaceId }
}

function useLeaveOrganization(organization: PlatformOrganization) {
  const fixture = useFixtureSettings()
  const router = useRouter()
  const hrefFor = usePlatformHref()
  return () => {
    if (fixture) router.replace(hrefFor(surfaceHref(organization, '/home')))
    else openAcrossOrganizations(APP_ENTRY_PATH)
  }
}

/**
 * Removing members from the organization: the credentials they own that stop working, checked for
 * every target before the confirm, then the removals a few at a time. `checking` holds the confirm
 * through any refetch so the admin never consents to a stale list; a failed check cautions and
 * still allows it. Removing yourself leaves.
 */
export function useMemberRemoval<T extends { userId: string; isSelf: boolean }>(
  targets: readonly T[] | null,
  /** After a partial failure, the targets still to remove, so a retry sends only those. */
  onRemaining: (targets: T[]) => void
) {
  const organization = useOrganization()
  const leave = useLeaveOrganization(organization)
  const organizationId = organization.organization.id
  /** The targets whose removal has started: the removals' own invalidations never re-read it. */
  const [removing, setRemoving] = useState<readonly T[] | null>(null)
  const impact = useMemberRemovalImpacts(
    organizationId,
    (targets ?? []).map((target) => target.userId),
    removing !== targets
  )
  const remove = useRemoveMember()
  return {
    credentials: [...new Set(impact.data?.map((credential) => credential.displayName) ?? [])],
    checking: impact.isFetching,
    checkFailed: impact.isError,
    /** Removes every target, then rejects naming how many could not be removed. */
    confirm: async () => {
      if (!targets?.length) return
      setRemoving(targets)
      const { failed, reason } = await settleEach(targets, (target) =>
        remove.mutateAsync({ memberId: target.userId, orgId: organizationId })
      )
      if (targets.some((target) => target.isSelf && !failed.includes(target))) leave()
      if (reason === null) return
      onRemaining(failed)
      throw new Error(
        targets.length === 1
          ? reason
          : `Couldn't remove ${failed.length} of ${targets.length}. ${reason}`
      )
    },
  }
}

export function useOwnershipTransfer() {
  const organization = useOrganization()
  const leave = useLeaveOrganization(organization)
  const fixture = useFixtureSettings()
  const organizationId = organization.organization.id
  const transfer = useTransferOwnership()
  const portal = useOpenBillingPortal()
  const [portalError, setPortalError] = useState<string | null>(null)
  return {
    portalDisabled: fixture || portal.isPending,
    portalPending: portal.isPending,
    portalError,
    /** The hook's default stays on the organization; this surface only offers hand-off and leave. */
    confirm: async (newOwnerUserId: string) => {
      const result = await transfer.mutateAsync({
        orgId: organizationId,
        newOwnerUserId,
        alsoLeave: true,
      })
      if (result.left) leave()
    },
    openBillingPortal: () => {
      if (fixture || portal.isPending) return
      setPortalError(null)
      portal.open(
        {
          context: 'organization',
          organizationId,
          returnUrl: `${getBaseUrl()}${APP_ENTRY_PATH}`,
        },
        (error) =>
          setPortalError(
            getErrorMessage(error, 'Failed to open Stripe billing portal. Please try again.')
          )
      )
    },
  }
}

/**
 * A member's credit cap. Hosted only: only hosted deployments enforce it. A member without their
 * own cap follows the organization's default; `null` saved clears their own cap back to it.
 */
export function useMemberCredits(userId: string) {
  const organizationId = useOrganization().organization.id
  const limit = useOrganizationMemberUsageLimit(organizationId, userId)
  const update = useUpdateOrganizationMemberUsageLimit()
  const usage = limit.data
  return {
    loading: limit.isLoading,
    error: limit.error,
    retry: () => void limit.refetch(),
    usage,
    /** The member's own cap; null when they follow the default (or have no cap override). */
    ownLimit: usage?.memberCreditLimit ?? null,
    defaultLimit: usage?.defaultCreditLimit ?? null,
    /** A member row with no limit: no cap applies to them, even with a default. */
    noCapOverride: usage?.limitSource === 'member' && usage.memberCreditLimit === null,
    /** Whether the member has their own cap row that a default could replace. */
    canResetToDefault: usage?.defaultCreditLimit != null && usage.limitSource === 'member',
    saving: update.isPending,
    save: async (creditLimit: number | null) => {
      await update.mutateAsync({ orgId: organizationId, userId, creditLimit })
    },
  }
}

/**
 * The organization's default member credit cap, the cap for everyone without their own, owners and
 * admins included. Mount per open: the saved value is offered only once read since mounting, so a
 * stale cached default never seeds a draft that would undo another admin's change.
 */
export function useDefaultMemberCredits() {
  const organizationId = useOrganization().organization.id
  const [openedAt] = useState(Date.now)
  const query = useOrganizationDefaultMemberUsageLimit(organizationId)
  const update = useUpdateOrganizationDefaultMemberUsageLimit()
  const fresh = query.data !== undefined && query.dataUpdatedAt >= openedAt
  return {
    /** Undefined until read since opening; null when the organization sets no default. */
    savedLimit: fresh ? query.data?.creditLimit : undefined,
    error: query.isError && !query.isFetching ? query.error : null,
    retry: () => void query.refetch(),
    save: async (creditLimit: number | null) => {
      await update.mutateAsync({ orgId: organizationId, creditLimit })
    },
  }
}

interface InviteScope {
  /** The organization the invite joins; null for a personal workspace. */
  organizationId: string | null
  /** The workspace the invite grants access to; null invites to the organization alone. */
  workspaceId: string | null
  /** Whether the viewer administers the organization, so may read its seats. */
  isOrganizationAdmin: boolean
  /** The seat model is read only while the dialog is open. */
  open: boolean
}

/** The role an invite grants: an organization role, or a workspace's access level. */
export type InviteRole =
  | { kind: 'organization'; role: 'member' | 'admin' }
  | { kind: 'workspace'; permission: WorkspacePermission }

/**
 * Sending invitations, the one flow behind Members and a workspace's Teammates. The seat hint is
 * advisory by design: the server decides per email, and an existing member or an invitee forced
 * external takes no seat. A personal workspace's invitee always joins as a new seat.
 */
export function useInvite({ organizationId, workspaceId, isOrganizationAdmin, open }: InviteScope) {
  const { billingEnabled } = useDeploymentShape()
  const { data: session } = useSession()
  const canSeeSeats = billingEnabled && organizationId !== null && isOrganizationAdmin
  const seats = useOrganizationPlanSeats(organizationId ?? '', { enabled: open && canSeeSeats })
  const send = useSendWorkspaceInvitations()
  const viewerEmail = session?.user?.email?.toLowerCase()
  const seatData = canSeeSeats ? seats.data?.data : undefined
  return {
    addressProblem: (address: string): string | null => {
      const format = quickValidateEmail(address)
      if (!format.isValid) return format.reason ?? 'Invalid email'
      return address.toLowerCase() === viewerEmail ? 'You cannot invite yourself' : null
    },
    seatHint: (count: number): string | undefined => {
      if (organizationId !== null) return inviteSeatHint(seatData?.seatCapKind, seatData, count)
      return billingEnabled ? inviteSeatHint('on-demand', undefined, count) : undefined
    },
    /** Resolves with the addresses that failed, and their reasons when any did. */
    submit: async (emails: string[], grant: InviteRole) => {
      const result = await send.mutateAsync({
        workspaceIds: workspaceId ? [workspaceId] : [],
        emails,
        permission: grant.kind === 'workspace' ? grant.permission : 'write',
        membership:
          grant.kind === 'organization' ? grant.role : organizationId ? 'member' : undefined,
        organizationId,
      })
      const sent = [
        result.added.length > 0 && `${plural(result.added.length, 'member')} added`,
        result.successful.length > 0 && `${plural(result.successful.length, 'invite')} sent`,
        result.requested.length > 0 && 'Sent to your organization admins for approval',
      ].filter(Boolean)
      if (sent.length > 0) toast.success(sent.join(' · '))
      return {
        failed: result.failed.map((failure) => failure.email),
        message: result.failed.length
          ? buildInviteFailureMessage(result.failed, emails.length)
          : null,
      }
    },
  }
}
