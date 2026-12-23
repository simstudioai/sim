'use client'

import { useState } from 'react'
import { toast } from '@sim/emcn'
import { ArrowLeftRight, LogOut, UserPlus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { InviteModal } from '@/app/workspace/[workspaceId]/components/invite-modal'
import { SeatsSection } from '@/app/workspace/[workspaceId]/settings/components/seats-section'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  MemberRemovalDialog,
  type MemberRemovalTarget,
  OrganizationMemberDirectory,
  TransferOwnershipDialog,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  useOrganization,
  useOrganizationRoster,
  useOrganizationSummary,
  useTransferOwnership,
} from '@/hooks/queries/organization'
import { useOrganizationPlanSeats } from '@/hooks/queries/organization-plan-seats'
import { useOpenBillingPortal } from '@/hooks/queries/subscription'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const logger = createLogger('TeamManagement')

interface TeamManagementProps {
  organizationId: string
  canInviteMembers?: boolean
  billingHref: string
  /** Where a person's page opens, for an organization admin; without it the rows are read-only. */
  memberHref?: (userId: string) => string
}

export function TeamManagement({
  organizationId,
  billingHref,
  canInviteMembers,
  memberHref,
}: TeamManagementProps) {
  const { data: session } = useSession()
  const { billingEnabled } = useDeploymentShape()
  const { isInvitationsDisabled } = usePermissionConfig()
  const invitationsDisabled =
    canInviteMembers === undefined ? isInvitationsDisabled : !canInviteMembers
  const [memberQuery, setMemberQuery] = useSettingsSearch()

  const organizationQuery = useOrganization(organizationId)
  const {
    isLoading,
    error: orgError,
    isFetchedAfterMount: isOrganizationFetchedAfterMount,
    isFetching: isOrganizationFetching,
    refetch: refetchOrganization,
  } = organizationQuery
  const organization = isBlockingQueryError(organizationQuery) ? undefined : organizationQuery.data

  const rosterQuery = useOrganizationRoster(
    organizationId,
    useSearchFilterValue(memberQuery, SEARCH_DEBOUNCE_MS).trim()
  )
  const rosterBlocked = isBlockingQueryError(rosterQuery)
  const roster = rosterBlocked ? undefined : rosterQuery.data
  const {
    isLoading: isLoadingRoster,
    error: rosterError,
    isFetchedAfterMount: isRosterFetchedAfterMount,
    isFetching: isRosterFetching,
    refetch: refetchRoster,
  } = rosterQuery

  // Only the roster's own read of the caller or the server's role read is authoritative:
  // Better Auth's full-organization read caps its member list and can omit or lag the caller.
  const rosterRole = roster?.viewer?.role
  const organizationSummary = useOrganizationSummary(organizationId, {
    enabled: rosterError !== null,
    // rq-lint-allow: the role below must come from a read made on this mount, by the current session
    refetchOnMount: 'always',
  })
  // Fetched on this mount, so the identity-scoped role belongs to the current session.
  const summaryRole =
    organizationSummary.isFetchedAfterMount && !isBlockingQueryError(organizationSummary)
      ? organizationSummary.data?.userRole
      : undefined
  const confirmedRole = rosterRole ?? summaryRole
  const adminOrOwner = isOrgAdminRole(
    confirmedRole ??
      organization?.members.find((member) => member.user.email === session?.user?.email)?.role ??
      'member'
  )
  const canLeave = confirmedRole !== undefined && confirmedRole !== 'owner'
  /** Ownership can only pass to another member, so a lone owner is offered no transfer. */
  const isSoleMember =
    organization !== undefined &&
    !organization.members.some((member) => member.user.email !== session?.user?.email)

  const organizationBillingQuery = useOrganizationPlanSeats(organizationId, {
    enabled: billingEnabled && adminOrOwner,
  })
  const organizationBillingData = isBlockingQueryError(organizationBillingQuery)
    ? undefined
    : organizationBillingQuery.data
  const {
    isLoading: isOrgBillingLoading,
    error: organizationBillingError,
    isFetchedAfterMount: isOrganizationBillingFetchedAfterMount,
    isFetching: isOrganizationBillingFetching,
    refetch: refetchOrganizationBilling,
  } = organizationBillingQuery

  const transferOwnershipMutation = useTransferOwnership()
  const openBillingPortal = useOpenBillingPortal()

  const [inviteModalOpen, setInviteModalOpen] = useState(false)
  const [removal, setRemoval] = useState<{
    open: boolean
    target: MemberRemovalTarget | null
  }>({ open: false, target: null })
  const [transferDialogOpen, setTransferDialogOpen] = useState(false)
  const [transferPortalError, setTransferPortalError] = useState<string | null>(null)

  const totalSeats = organizationBillingData?.data?.totalSeats ?? 0
  const usedSeats =
    organizationBillingData?.data?.memberSeats ?? organizationBillingData?.data?.membersTotal ?? 0
  const reservedSeats = organizationBillingData?.data?.usedSeats ?? 0
  const pendingSeats = Math.max(0, reservedSeats - usedSeats)

  /**
   * Organization plan metadata comes from the primary database; Better Auth's
   * `client.subscription.list` does not reliably surface org-scoped subscriptions.
   */
  const orgBilling = billingEnabled ? (organizationBillingData?.data ?? null) : null
  const orgSubscription = orgBilling?.subscriptionPlan
    ? {
        id: orgBilling.organizationId,
        plan: orgBilling.subscriptionPlan,
        status: orgBilling.subscriptionStatus ?? 'active',
        referenceId: orgBilling.organizationId,
      }
    : null

  const handleLeave = () => {
    if (!session?.user) return
    setRemoval({
      open: true,
      target: { userId: session.user.id, name: 'yourself', isSelf: true, isExternal: false },
    })
  }

  const handleTransferDialogOpenChange = (next: boolean) => {
    setTransferDialogOpen(next)
    if (!next) {
      transferOwnershipMutation.reset()
      setTransferPortalError(null)
    }
  }

  const handleOpenTransferDialog = () => {
    transferOwnershipMutation.reset()
    setTransferPortalError(null)
    setTransferDialogOpen(true)
  }

  const handleConfirmTransfer = async (newOwnerUserId: string) => {
    const result = await transferOwnershipMutation.mutateAsync({
      orgId: organizationId,
      newOwnerUserId,
      alsoLeave: true,
    })
    if (result.left) {
      window.location.href = APP_ENTRY_PATH
    } else if (result.warning) {
      toast.warning('Ownership transferred', { description: result.warning })
    }
  }

  const handleOpenTransferBillingPortal = () => {
    setTransferPortalError(null)
    const portalWindow = window.open('', '_blank')
    openBillingPortal.mutate(
      {
        context: 'organization',
        organizationId,
        returnUrl: `${getBaseUrl()}${APP_ENTRY_PATH}`,
      },
      {
        onSuccess: (data) => {
          if (portalWindow) {
            portalWindow.location.href = data.url
          } else {
            window.location.href = data.url
          }
        },
        onError: (error) => {
          portalWindow?.close()
          logger.error('Failed to open billing portal from transfer dialog', { error })
          setTransferPortalError(
            getErrorMessage(error, "Couldn't open the Stripe billing portal. Try again.")
          )
        },
      }
    )
  }

  if (!organization) {
    if (isLoading && !isOrganizationFetchedAfterMount) return null
    return (
      <SettingsPanel>
        <SettingsQueryErrorState
          error={orgError}
          fallback="Couldn't load organization"
          isRetrying={isOrganizationFetching}
          onRetry={() => void refetchOrganization()}
        />
      </SettingsPanel>
    )
  }

  return (
    <>
      <SettingsPanel
        search={{
          value: memberQuery,
          onChange: setMemberQuery,
          placeholder: 'Search members…',
        }}
        actions={[
          ...(confirmedRole === 'owner' && !isSoleMember
            ? [
                {
                  id: 'transfer-ownership',
                  label: 'Transfer ownership',
                  icon: ArrowLeftRight,
                  onSelect: handleOpenTransferDialog,
                  disabled: roster === undefined,
                  disabledReason: roster === undefined ? "Members haven't loaded" : undefined,
                },
              ]
            : []),
          ...(canLeave
            ? [
                {
                  id: 'delete',
                  label: 'Leave organization',
                  icon: LogOut,
                  onSelect: handleLeave,
                },
              ]
            : []),
          ...(adminOrOwner && roster !== undefined
            ? [
                {
                  id: 'invite',
                  label: 'Invite',
                  icon: UserPlus,
                  variant: 'primary' as const,
                  onSelect: () => setInviteModalOpen(true),
                  disabled: invitationsDisabled,
                  disabledReason: invitationsDisabled ? 'Invitations are disabled' : undefined,
                },
              ]
            : []),
        ]}
      >
        {orgError && (
          <SettingsQueryErrorState
            error={orgError}
            fallback="Couldn't load organization"
            isRetrying={isOrganizationFetching}
            onRetry={() => void refetchOrganization()}
          />
        )}
        {billingEnabled && adminOrOwner && organizationBillingError && (
          <SettingsQueryErrorState
            error={organizationBillingError}
            fallback="Couldn't load seat information"
            isRetrying={isOrganizationBillingFetching}
            onRetry={() => void refetchOrganizationBilling()}
          />
        )}
        {billingEnabled &&
          adminOrOwner &&
          ((organizationBillingError ||
            (isOrganizationBillingFetching && isOrganizationBillingFetchedAfterMount)) &&
          organizationBillingData === undefined ? null : (
            <SeatsSection
              usage={{
                billingHref,
                subscription: orgSubscription,
                isLoadingSubscription: isOrgBillingLoading,
                totalSeats,
                usedSeats,
                pendingSeats,
                seatsAreBaseline: organizationBillingData?.data?.seatCapKind === 'baseline',
              }}
            />
          ))}

        {rosterError && (rosterBlocked || !rosterQuery.isFetchNextPageError) && (
          <SettingsQueryErrorState
            error={rosterError}
            fallback="Couldn't load organization members"
            isRetrying={isRosterFetching}
            onRetry={() => void refetchRoster()}
          />
        )}
        {isLoadingRoster && !isRosterFetchedAfterMount ? null : (rosterError ||
            (isRosterFetching && isRosterFetchedAfterMount)) &&
          roster === undefined ? null : (
          <OrganizationMemberDirectory
            canManage={adminOrOwner}
            memberHref={memberHref}
            organizationId={organization.id}
            roster={roster ?? null}
            pagination={rosterQuery}
            currentUserId={session?.user?.id ?? ''}
            query={memberQuery}
          />
        )}
      </SettingsPanel>

      {adminOrOwner && (
        <InviteModal
          open={inviteModalOpen}
          onOpenChange={setInviteModalOpen}
          organizationId={organization.id}
          isOrganizationAdmin={adminOrOwner}
          canInvite={adminOrOwner && !invitationsDisabled}
        />
      )}

      <TransferOwnershipDialog
        open={transferDialogOpen}
        onOpenChange={handleTransferDialogOpenChange}
        organizationId={organization.id}
        staysAsAdmin={roster?.viewer?.isRoleDirectoryManaged === true}
        currentUserId={session?.user?.id ?? ''}
        portalError={transferPortalError}
        hasPaidSubscription={Boolean(orgSubscription)}
        isOpeningBillingPortal={openBillingPortal.isPending}
        onConfirm={handleConfirmTransfer}
        onOpenBillingPortal={handleOpenTransferBillingPortal}
      />

      <MemberRemovalDialog
        organizationId={organizationId}
        open={removal.open}
        target={removal.target}
        onClose={() => setRemoval((current) => ({ ...current, open: false }))}
        onRemoved={(target) => {
          setRemoval((current) => ({ ...current, open: false }))
          if (target.isSelf) window.location.href = APP_ENTRY_PATH
        }}
      />
    </>
  )
}
