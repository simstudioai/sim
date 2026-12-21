'use client'

import { Fragment } from 'react'
import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipModalSeparator,
  ChipTag,
  toast,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import type { MyInvitation } from '@/lib/api/contracts/invitations'
import { describeInvitationAcceptance } from '@/lib/invitations/acceptance-notice'
import { getInvitationErrorMessage } from '@/lib/invitations/error-messages'
import { getWorkspaceInitial } from '@/lib/workspaces/initials'
import { buildVerifyEmailPath } from '@/app/(auth)/auth-redirect'
import { InvitationDisclosure } from '@/app/invite/components/invitation-disclosure'
import { InvitationWorkspaceAccess } from '@/app/invite/components/invitation-workspace-access'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsResourceRow } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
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
 * offers to verify. When the server withholds the rows until the email is verified,
 * it sends only how many invitations wait, so the modal offers to verify and come back here.
 */
export function ViewInvitationsModal({ open, onOpenChange }: ViewInvitationsModalProps) {
  const invitationsQuery = useMyPendingInvitations(open)
  const invitations = invitationsQuery.data?.invitations ?? []
  const withheldCount = invitationsQuery.data?.withheldCount ?? 0
  const acceptInvitation = useAcceptMyInvitation()
  const declineInvitation = useDeclineMyInvitation()
  const router = useRouter()

  const isBusy = acceptInvitation.isPending || declineInvitation.isPending

  const showFailure = (error: unknown, inv: MyInvitation, fallback: string) => {
    const code = getErrorMessage(error, '')
    const message = getInvitationErrorMessage(code, fallback)
    if (code !== 'email-not-verified') {
      toast.error(message)
      return
    }
    onOpenChange(false)
    toast.error(message, {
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
      showFailure(error, inv, 'Failed to accept invitation. It may have expired.')
    }
  }

  const handleDecline = async (inv: MyInvitation) => {
    try {
      await declineInvitation.mutateAsync({ invitationId: inv.id })
    } catch (error) {
      logger.error('Failed to decline invitation', { error })
      showFailure(error, inv, 'Failed to decline invitation')
    }
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Pending invitations'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Invitations</ChipModalHeader>
      <ChipModalBody>
        {invitationsQuery.isError ? (
          <SettingsQueryErrorState
            error={invitationsQuery.error}
            fallback='Failed to load invitations'
            isRetrying={invitationsQuery.isFetching}
            onRetry={() => void invitationsQuery.refetch()}
            variant='inline'
          />
        ) : invitationsQuery.isPending ? (
          <SettingsEmptyState variant='inline'>Loading invitations...</SettingsEmptyState>
        ) : withheldCount > 0 ? (
          <SettingsEmptyState variant='inline'>
            {withheldCount === 1
              ? 'Verify your email to see your invitation'
              : `Verify your email to see your ${withheldCount} invitations`}
          </SettingsEmptyState>
        ) : invitations.length === 0 ? (
          <SettingsEmptyState variant='inline'>No pending invitations</SettingsEmptyState>
        ) : (
          invitations.map((inv, index) => {
            const isDisclosureMissing = inv.membershipIntent === 'internal' && !inv.joinPreview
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
                  onClick={() => void handleDecline(inv)}
                  aria-label={`Decline invitation to ${invitationLabel(inv)}`}
                >
                  Decline
                </Chip>
                <Chip
                  variant='primary'
                  disabled={isBusy || isDisclosureMissing}
                  onClick={() => void handleAccept(inv)}
                >
                  Accept
                </Chip>
              </div>
            )
            return (
              <Fragment key={inv.id}>
                {index > 0 && <ChipModalSeparator />}
                <section aria-label={`Invitation to ${invitationLabel(inv)}`} className='space-y-4'>
                  <div className='flex flex-wrap items-center gap-3 px-2'>
                    <div className='min-w-0 flex-1 basis-[240px]'>
                      <SettingsResourceRow
                        flush
                        icon={
                          singleWorkspaceGrant && (
                            <IdentityTile
                              initial={getWorkspaceInitial(
                                singleWorkspaceGrant.workspaceName ?? undefined
                              )}
                              logoUrl={singleWorkspaceGrant.workspaceLogoUrl}
                            />
                          )
                        }
                        iconVariant='custom'
                        title={invitationLabel(inv)}
                        description={inv.inviterName ? `Invited by ${inv.inviterName}` : 'Invited'}
                        badge={
                          singleWorkspaceGrant && (
                            <ChipTag variant='gray'>
                              {singleWorkspaceGrant.permission} access
                            </ChipTag>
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
      {withheldCount > 0 ? (
        <ChipModalFooter
          onCancel={() => onOpenChange(false)}
          primaryAction={{
            label: 'Verify email',
            onClick: () =>
              router.push(
                buildVerifyEmailPath(`${window.location.pathname}${window.location.search}`)
              ),
          }}
        />
      ) : invitations.length === 0 ? (
        <ChipModalFooter
          defaultAction='dismiss'
          cancelLabel='Done'
          onCancel={() => onOpenChange(false)}
        />
      ) : null}
    </ChipModal>
  )
}
