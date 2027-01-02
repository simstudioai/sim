'use client'

import { useCallback, useMemo, useState } from 'react'
import { ChipDropdown, type ChipDropdownOption, ChipModalField, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { SEAT_CLASS_LABELS } from '@/components/permissions'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { countLabel } from '@/lib/core/utils/count-label'
import { buildInviteFailureMessage } from '@/lib/invitations/error-messages'
import type { PermissionType } from '@/lib/workspaces/permissions/utils'
import {
  InviteDialog,
  validateInviteEmail,
} from '@/app/workspace/[workspaceId]/components/invite-modal/invite-dialog'
import { useOptionalWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useSendWorkspaceInvitations } from '@/hooks/queries/invitations'
import { useOrganizationPlanSeats } from '@/hooks/queries/organization-plan-seats'
import { useAdminWorkspaces } from '@/hooks/queries/workspace'

const logger = createLogger('InviteModal')

const ACCESS_OPTIONS = [
  { value: 'admin', label: 'Admin' },
  { value: 'write', label: 'Write' },
  { value: 'read', label: 'Read' },
] as const

const MEMBERSHIP_OPTIONS = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
  { value: 'external', label: 'External' },
  { value: 'search', label: SEAT_CLASS_LABELS.search },
] as const

type Membership = (typeof MEMBERSHIP_OPTIONS)[number]['value']

const MEMBERSHIP_HINTS: Partial<Record<Membership, string>> = {
  external: "Selected workspaces only. Doesn't use a seat. Requires an existing paid Sim plan",
  search: "Sim Search only, no workspaces. Doesn't use a seat",
}

const EMPTY_WORKSPACE_IDS: string[] = []
const WORKSPACES_TRIGGER_ID = 'invite-workspaces-trigger'

interface InviteModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * Workspace the invite starts from. Pre-selected on open, and the only
   * option outside an organization — personal workspaces are invited to one at
   * a time. Omit when inviting from organization settings, where no single
   * workspace is in context.
   */
  workspaceId?: string
  workspaceName?: string
  /** Organization the invite is scoped to; null for a personal workspace. */
  organizationId?: string | null
  /** Set when the plan or policy blocks invites for this workspace. */
  inviteDisabledReason?: string | null
  /** False when the viewer lacks permission to invite. */
  canInvite?: boolean
  /** Target-organization authority when this modal is rendered outside a workspace. */
  isOrganizationAdmin?: boolean
}

/**
 * The single invite surface: pick people, pick the workspaces to give them,
 * pick what they become in the organization. Every entry point renders this,
 * so an invite means the same thing wherever it is sent from.
 */
export function InviteModal({
  open,
  onOpenChange,
  workspaceId,
  workspaceName,
  organizationId = null,
  inviteDisabledReason = null,
  canInvite = true,
  isOrganizationAdmin,
}: InviteModalProps) {
  const [emails, setEmails] = useState<string[]>([])
  const [selectedWorkspaceIds, setSelectedWorkspaceIds] = useState<string[]>(
    workspaceId ? [workspaceId] : EMPTY_WORKSPACE_IDS
  )
  const [access, setAccess] = useState<PermissionType>('write')
  const [membership, setMembership] = useState<Membership>('member')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  /**
   * Seed a fresh invite each time the modal opens, so a re-open never inherits
   * the previous attempt and the pre-selected workspace tracks the one the
   * viewer is actually in.
   */
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setEmails([])
      setSelectedWorkspaceIds(workspaceId ? [workspaceId] : EMPTY_WORKSPACE_IDS)
      setAccess('write')
      setMembership('member')
      setErrorMessage(null)
    }
  }

  const { data: session } = useSession()
  const { billingEnabled, emailConfigured = true } = useDeploymentShape()
  const isOrganizationInvite = Boolean(organizationId)
  const organizationOnly = isOrganizationInvite && !workspaceId

  const sendInvitations = useSendWorkspaceInvitations()
  const isSubmitting = sendInvitations.isPending

  /**
   * Only organization invites offer a choice of workspaces: a personal
   * workspace has no siblings an invite can span.
   */
  const { data: adminWorkspaces } = useAdminWorkspaces(organizationId, {
    enabled: open && isOrganizationInvite && !organizationOnly,
  })

  const workspaceOptions = useMemo<ChipDropdownOption[]>(() => {
    if (!isOrganizationInvite) {
      return workspaceId ? [{ value: workspaceId, label: workspaceName ?? 'This workspace' }] : []
    }
    const options = (adminWorkspaces ?? [])
      .filter((workspace) => workspace.inviteMembersEnabled || workspace.id === workspaceId)
      .map((workspace) => ({ value: workspace.id, label: workspace.name }))
    // The pre-selected workspace keeps its label while the list loads, or when it leaves it out.
    if (workspaceId && !options.some((option) => option.value === workspaceId)) {
      options.unshift({ value: workspaceId, label: workspaceName ?? 'This workspace' })
    }
    return options
  }, [isOrganizationInvite, adminWorkspaces, workspaceId, workspaceName])

  /**
   * Seat data is organization-admin-only, and the prop can lag the route, so
   * it is fetched solely when the viewer administers the organization the page
   * is actually hosted by.
   */
  const hostContext = useOptionalWorkspaceHostContext()
  /**
   * Organization Admin is an organization-level grant — it carries admin on every
   * workspace the org owns plus member and billing management — so it is only
   * offered to someone who already holds it. The batch endpoint enforces the same
   * rule; this only keeps the UI from presenting an option that would be refused.
   */
  const canGrantOrganizationAdmin =
    isOrganizationInvite &&
    (isOrganizationAdmin ??
      (hostContext?.hostOrganizationId === organizationId &&
        hostContext.viewer.isHostOrganizationAdmin))
  const membershipOptions = MEMBERSHIP_OPTIONS.filter(
    (option) =>
      (option.value !== 'admin' || canGrantOrganizationAdmin) &&
      (option.value !== 'external' || !organizationOnly) &&
      (option.value !== 'search' || organizationOnly)
  )
  const canViewOrganizationBilling = canGrantOrganizationAdmin

  const { data: organizationBillingData } = useOrganizationPlanSeats(organizationId ?? '', {
    enabled: open && billingEnabled && canViewOrganizationBilling,
  })

  const totalSeats = organizationBillingData?.data?.totalSeats ?? 0
  const usedSeats = organizationBillingData?.data?.usedSeats ?? 0
  const availableSeats = Math.max(0, totalSeats - usedSeats)
  /**
   * Only a fixed seat cap gates invites. Team seats are provisioned when an invitee accepts, a
   * self-serve Enterprise contract trues up seats past its baseline, and externals never take one.
   */
  const hasFixedSeatCap = organizationBillingData?.data?.seatCapKind === 'fixed'
  const hasSeatData = canViewOrganizationBilling && hasFixedSeatCap && totalSeats > 0
  /**
   * Advisory only. The server decides per email and does not charge a seat for
   * everyone: an existing organization member is granted access directly, and an
   * invitee who already belongs to another organization is forced external. A
   * hard block here refused batches the API would have accepted, so this warns
   * and lets the send proceed — per-email failures come back with reasons.
   */
  const usesSeat = membership !== 'external' && membership !== 'search'
  const mayExceedSeatCapacity = hasSeatData && usesSeat && emails.length > availableSeats
  const seatLimitReason = mayExceedSeatCapacity
    ? `Only ${countLabel(availableSeats, 'seat')} available. Extra invites may fail. External collaborators and existing members don't use seats`
    : null
  /**
   * Tells the inviter what accepting costs, since the seat is charged then rather than now. An
   * organization invite needs the seat model, which only billing admins can read; a personal
   * workspace's invitee always joins as a new seat.
   */
  const seatCapKind = isOrganizationInvite
    ? organizationBillingData?.data?.seatCapKind
    : 'on-demand'
  const seatChargeHint =
    billingEnabled && canInvite && usesSeat
      ? seatCapKind === 'baseline'
        ? 'New members past your contracted seats are billed at the next seat true-up'
        : seatCapKind === 'on-demand'
          ? 'Each new member adds a paid seat when they accept, prorated for this period'
          : null
      : null

  const validateEmail = useCallback(
    (email: string): string | null => {
      const formatError = validateInviteEmail(email)
      if (formatError) return formatError
      if (session?.user?.email && session.user.email.toLowerCase() === email) {
        return "You can't invite yourself"
      }
      return null
    },
    [session?.user?.email]
  )

  const handleEmailsChange = useCallback((next: string[]) => {
    setEmails(next)
    setErrorMessage(null)
  }, [])

  const handleSend = (toInvite: string[]) => {
    setErrorMessage(null)
    if (toInvite.length === 0 || (!organizationOnly && selectedWorkspaceIds.length === 0)) return

    sendInvitations.mutate(
      {
        workspaceIds: selectedWorkspaceIds,
        emails: toInvite,
        permission: access,
        ...(membership === 'search'
          ? ({ membership: 'member', seatClass: 'search' } as const)
          : { membership: isOrganizationInvite ? membership : undefined }),
        organizationId,
      },
      {
        onSuccess: (result) => {
          const parts: string[] = []
          if (result.added.length > 0) {
            parts.push(`${countLabel(result.added.length, 'member')} added`)
          }
          if (result.successful.length > 0) {
            parts.push(
              `${countLabel(result.successful.length, 'invite')} ${emailConfigured ? 'sent' : 'created'}`
            )
          }
          if (result.requested.length > 0) {
            parts.push('Sent to your organization admins for approval')
          }
          if (parts.length > 0) {
            toast.success(parts.join(' · '))
          }
          if (result.successful.length > 0 && !emailConfigured) {
            toast.warning("Email isn't set up. No invite was sent", {
              description: organizationOnly
                ? 'Ask your server admin to set up email'
                : 'Copy the invite link from Teammates and share it',
            })
          }

          if (result.failed.length > 0) {
            // Keep the failed addresses in the field, with the reasons, for retry.
            setEmails(result.failed.map((failure) => failure.email))
            setErrorMessage(buildInviteFailureMessage(result.failed, toInvite.length))
            return
          }

          setEmails([])
          onOpenChange(false)
        },
        onError: (error) => {
          logger.error('Failed to invite teammates', { error })
          setErrorMessage(getUserFacingErrorMessage(error, "Couldn't send invites"))
        },
      }
    )
  }

  const isSendDisabled =
    !canInvite ||
    Boolean(inviteDisabledReason) ||
    isSubmitting ||
    (!organizationOnly && selectedWorkspaceIds.length === 0) ||
    (organizationOnly && !canGrantOrganizationAdmin)

  return (
    <InviteDialog
      open={open}
      onOpenChange={onOpenChange}
      title={organizationOnly ? 'Invite members' : 'Invite teammates'}
      srTitle={
        organizationOnly
          ? 'Invite members to organization'
          : `Invite teammates to ${workspaceName || 'workspace'}`
      }
      emails={emails}
      onEmailsChange={handleEmailsChange}
      validate={validateEmail}
      emailsHint={inviteDisabledReason ?? seatLimitReason ?? seatChargeHint}
      emailsPlaceholder={
        canInvite ? undefined : inviteDisabledReason || 'Only admins can invite teammates'
      }
      emailsDisabled={!canInvite}
      error={errorMessage}
      pending={isSubmitting}
      canSubmit={!isSendDisabled}
      onSubmit={handleSend}
    >
      {!organizationOnly && (
        <>
          <ChipModalField type='custom' title='Workspaces' required>
            {(aria) => (
              <ChipDropdown
                {...aria}
                id={WORKSPACES_TRIGGER_ID}
                aria-labelledby={`${aria['aria-labelledby']} ${WORKSPACES_TRIGGER_ID}`}
                multiple
                value={selectedWorkspaceIds}
                onChange={setSelectedWorkspaceIds}
                options={workspaceOptions}
                allLabel='Select workspaces'
                showAllOption={false}
                searchable={isOrganizationInvite}
                searchPlaceholder='Search workspaces…'
                fullWidth
                disabled={isSubmitting || !canInvite || workspaceOptions.length <= 1}
              />
            )}
          </ChipModalField>
          <ChipModalField
            type='dropdown'
            title='Workspace access'
            options={ACCESS_OPTIONS}
            value={access}
            placeholder='Select access'
            align='start'
            disabled={isSubmitting || !canInvite}
            onChange={setAccess}
          />
        </>
      )}
      {isOrganizationInvite && (
        <ChipModalField
          type='dropdown'
          title={organizationOnly ? 'Role' : 'Organization membership'}
          options={membershipOptions}
          value={membership}
          placeholder='Select membership'
          align='start'
          hint={MEMBERSHIP_HINTS[membership]}
          disabled={isSubmitting || !canInvite}
          onChange={setMembership}
        />
      )}
    </InviteDialog>
  )
}
