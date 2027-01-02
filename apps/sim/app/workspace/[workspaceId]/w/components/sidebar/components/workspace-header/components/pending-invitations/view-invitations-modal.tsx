'use client'

import { Fragment } from 'react'
import {
  ActivityRow,
  Badge,
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipModalSeparator,
  EmptyLine,
  toast,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import { QueryLoadError } from '@/components/resource-states'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import type { MyInvitation } from '@/lib/api/contracts/invitations'
import { describeInvitationAcceptance } from '@/lib/invitations/acceptance-notice'
import { getInvitationErrorMessage } from '@/lib/invitations/error-messages'
import { getWorkspaceInitial } from '@/lib/workspaces/initials'
import { buildVerifyEmailPath } from '@/app/(auth)/auth-redirect'
import { InvitationDisclosure } from '@/app/invite/components/invitation-disclosure'
import { InvitationWorkspaceAccess } from '@/app/invite/components/invitation-workspace-access'
import {
  useAcceptMyInvitation,
  useDeclineMyInvitation,
  useMyPendingInvitations,
} from '@/hooks/queries/invitations'

const logger = createLogger('ViewInvitationsModal')

/**
 * Display name for an invitation, mirroring the /invite page: organization
 * invites are labeled by the org (even when workspace grants ride along);
 * workspace invites by their workspace(s).
 */
function invitationLabel(inv: MyInvitation): string {
  if (inv.kind === 'organization') {
    return inv.organizationName ?? 'Organization'
  }
  const first = inv.grants[0]?.workspaceName
  if (first) {
    const extra = inv.grants.length - 1
    return extra > 0 ? `${first} +${extra}` : first
  }
  return 'Workspace'
}

interface ViewInvitationsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * The invitee-facing pending-invitations modal, opened from the workspace
 * switcher's "View invitations" entry. Accepting is session-bound (no token),
 * so it works regardless of which browser the invite email was opened in —
 * including the desktop app. Accepting closes the modal and navigates into
 * the joined workspace; declining keeps it open for the remaining rows. A refusal
 * for an unverified email closes it, because its overlay covers the toast that
 * offers to verify.
 */
export function ViewInvitationsModal({ open, onOpenChange }: ViewInvitationsModalProps) {
  const invitationsQuery = useMyPendingInvitations(open)
  const invitationsBlocked = isBlockingQueryError(invitationsQuery)
  const invitations = readableData(invitationsQuery) ?? []
  const acceptInvitation = useAcceptMyInvitation()
  const declineInvitation = useDeclineMyInvitation()
  const router = useRouter()

  const isBusy = acceptInvitation.isPending || declineInvitation.isPending
  const busyReason = acceptInvitation.isPending ? 'Accepting invitation' : 'Declining invitation'

  const showFailure = (error: unknown, inv: MyInvitation, title: string) => {
    const code = getErrorMessage(error, '')
    const description = getInvitationErrorMessage(code, '') || undefined
    if (code !== 'email-not-verified') {
      toast.error(title, { description })
      return
    }
    onOpenChange(false)
    toast.error(title, {
      description,
      action: {
        label: 'Verify email',
        onClick: () => router.push(buildVerifyEmailPath(`/invite/${inv.id}`)),
      },
    })
  }

  const handleAccept = async (inv: MyInvitation) => {
    if (isBusy || (inv.membershipIntent === 'internal' && !inv.joinPreview)) return
    try {
      const result = await acceptInvitation.mutateAsync({
        invitationId: inv.id,
        disclosedWorkspaceIds: inv.joinPreview?.workspaceIdsToMove,
        disclosedOutcome: inv.joinPreview?.outcome,
      })
      toast.success(describeInvitationAcceptance(inv, result.invitation))
      onOpenChange(false)
      router.push(result.redirectPath)
    } catch (error) {
      logger.error('Failed to accept invitation', { error })
      showFailure(error, inv, "Couldn't accept invitation")
    }
  }

  const handleDecline = async (inv: MyInvitation) => {
    try {
      await declineInvitation.mutateAsync({ invitationId: inv.id })
    } catch (error) {
      logger.error('Failed to decline invitation', { error })
      showFailure(error, inv, "Couldn't decline invitation")
    }
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Pending invitations'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Invitations</ChipModalHeader>
      <ChipModalBody>
        {invitationsQuery.isError && (
          <QueryLoadError query={invitationsQuery} fallback="Couldn't load invitations" />
        )}
        {invitationsBlocked || invitationsQuery.isPending ? null : invitations.length === 0 ? (
          <EmptyLine>No pending invitations</EmptyLine>
        ) : (
          invitations.map((inv, index) => {
            const isDisclosureMissing = inv.membershipIntent === 'internal' && !inv.joinPreview
            // A blocked invitation says why above; Accept would only fail with the same reason.
            const isBlocked = inv.joinPreview?.outcome === 'blocked'
            const singleWorkspaceGrant =
              inv.kind === 'workspace' && inv.grants.length === 1 ? inv.grants[0] : null
            const showJoinNotice = inv.joinPreview
              ? inv.joinPreview.outcome !== 'external'
              : inv.membershipIntent === 'internal'
            const showWorkspaceAccess = !singleWorkspaceGrant && inv.grants.length > 0
            const hasDetails = showJoinNotice || showWorkspaceAccess
            const actions = (
              <div className='ml-auto flex shrink-0 gap-2'>
                <Chip
                  disabled={isBusy}
                  disabledReason={busyReason}
                  onClick={() => void handleDecline(inv)}
                  aria-label={`Decline invitation to ${invitationLabel(inv)}`}
                >
                  Decline
                </Chip>
                {!isBlocked && (
                  <Chip
                    variant='primary'
                    disabled={isBusy || isDisclosureMissing}
                    disabledReason={isBusy ? busyReason : 'Refresh invitation first'}
                    onClick={() => void handleAccept(inv)}
                  >
                    Accept
                  </Chip>
                )}
              </div>
            )
            return (
              <Fragment key={inv.id}>
                {index > 0 && <ChipModalSeparator />}
                <section aria-label={`Invitation to ${invitationLabel(inv)}`} className='space-y-4'>
                  <div className='flex flex-wrap items-center gap-3 px-2'>
                    <div className='min-w-0 flex-1 basis-60'>
                      <ActivityRow
                        readOnly
                        flush
                        leading={
                          singleWorkspaceGrant && (
                            <IdentityTile
                              initial={getWorkspaceInitial(
                                singleWorkspaceGrant.workspaceName ?? undefined
                              )}
                              logoUrl={singleWorkspaceGrant.workspaceLogoUrl}
                            />
                          )
                        }
                        title={invitationLabel(inv)}
                        detail={inv.inviterName ? `Invited by ${inv.inviterName}` : 'Invited'}
                        textMetadata={
                          singleWorkspaceGrant && (
                            <Badge>{singleWorkspaceGrant.permission} access</Badge>
                          )
                        }
                      />
                    </div>
                    {!hasDetails && actions}
                  </div>
                  {showJoinNotice && (
                    <ChipModalField type='custom' title='Before you join'>
                      <InvitationDisclosure
                        invitation={inv}
                        joinPreview={inv.joinPreview}
                        showWorkspaceAccess={false}
                      />
                      {isDisclosureMissing && (
                        <Chip
                          disabled={isBusy || invitationsQuery.isFetching}
                          disabledReason={isBusy ? busyReason : 'Refreshing invitation'}
                          onClick={() => void invitationsQuery.refetch()}
                        >
                          Refresh invitation
                        </Chip>
                      )}
                    </ChipModalField>
                  )}
                  {showWorkspaceAccess && (
                    <ChipModalField type='custom' title='Workspace access'>
                      <InvitationWorkspaceAccess grants={inv.grants} />
                    </ChipModalField>
                  )}
                  {hasDetails && <div className='flex px-2'>{actions}</div>}
                </section>
              </Fragment>
            )
          })
        )}
      </ChipModalBody>
      {invitations.length === 0 && (
        <ChipModalFooter
          defaultAction='dismiss'
          cancelLabel='Close'
          onCancel={() => onOpenChange(false)}
        />
      )}
    </ChipModal>
  )
}
