'use client'

import { useMemo, useState } from 'react'
import {
  Avatar,
  Badge,
  Banner,
  ChipConfirmModal,
  ChipInput,
  cn,
  OverflowText,
  Search,
  Skeleton,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import {
  type RosterMember,
  useOrganizationMemberUsageLimit,
  useOrganizationRoster,
} from '@/hooks/queries/organization'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/** Someone the owner can hand the organization to. */
function isCandidate(member: RosterMember, currentUserId: string) {
  return member.userId !== currentUserId && member.role !== 'owner' && member.role !== 'external'
}

interface TransferOwnershipDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: string
  /** The directory refuses a managed owner's leave, so they stay on as an admin. */
  staysAsAdmin: boolean
  currentUserId: string
  isSubmitting: boolean
  error?: Error | null
  portalError?: string | null
  hasPaidSubscription: boolean
  isOpeningBillingPortal: boolean
  onConfirm: (newOwnerUserId: string) => Promise<void>
  onOpenBillingPortal: () => void
}

export function TransferOwnershipDialog({
  open,
  onOpenChange,
  organizationId,
  staysAsAdmin,
  currentUserId,
  isSubmitting,
  error,
  portalError,
  hasPaidSubscription,
  isOpeningBillingPortal,
  onConfirm,
  onOpenBillingPortal,
}: TransferOwnershipDialogProps) {
  const [search, setSearch] = useState('')
  /** Kept whole, so the pick and its credit-limit notice survive a search that hides it. */
  const [selectedMember, setSelectedMember] = useState<RosterMember | null>(null)
  const selectedUserId = selectedMember?.userId ?? null
  const { hosted } = useDeploymentShape()
  /** Whether anyone could take over at all, read without the search so it does not flicker. */
  const everyone = useOrganizationRoster(organizationId, '', { enabled: open })
  const searched = useOrganizationRoster(
    organizationId,
    useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim(),
    { enabled: open }
  )
  const members = searched.data?.members ?? []
  const isLoadingMembers = everyone.isPending

  const ownLimit = useOrganizationMemberUsageLimit(
    organizationId,
    currentUserId,
    open && hosted && staysAsAdmin
  )
  const isExemptFromDefault =
    staysAsAdmin &&
    ownLimit.data?.limitSource === 'none' &&
    ownLimit.data.defaultCreditLimit !== null

  const selectedLimit = useOrganizationMemberUsageLimit(
    organizationId,
    selectedMember?.userId,
    open && hosted
  )
  const removedCreditLimit = selectedLimit.data?.memberCreditLimit ?? null

  const candidates = useMemo(
    () =>
      members
        .filter((m) => isCandidate(m, currentUserId))
        .sort((a, b) => {
          if (a.role === 'admin' && b.role !== 'admin') return -1
          if (a.role !== 'admin' && b.role === 'admin') return 1
          return a.name.localeCompare(b.name)
        }),
    [members, currentUserId]
  )

  const hasCandidates =
    everyone.hasNextPage ||
    (everyone.data?.members ?? []).some((member) => isCandidate(member, currentUserId))

  const handleClose = (next: boolean) => {
    if (!next) {
      setSearch('')
      setSelectedMember(null)
    }
    onOpenChange(next)
  }

  const handleConfirm = async () => {
    if (!selectedUserId) return
    await onConfirm(selectedUserId)
  }

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={handleClose}
      srTitle='Leave organization'
      title='Leave organization'
      defaultAction='none'
      confirm={{
        label: 'Transfer & leave',
        onClick: handleConfirm,
        pending: isSubmitting,
        pendingLabel: 'Transferring...',
        disabled:
          !selectedUserId ||
          !hasCandidates ||
          isLoadingMembers ||
          ownLimit.isLoading ||
          selectedLimit.isLoading,
      }}
    >
      <div className='flex flex-col gap-4'>
        {isLoadingMembers ? (
          <div className='space-y-3'>
            <Skeleton className='h-4 w-3/4' />
            <Skeleton className='h-4 w-1/2' />
            <div className='space-y-2 pt-2'>
              <Skeleton className='h-10 w-full' />
              <Skeleton className='h-10 w-full' />
              <Skeleton className='h-10 w-full' />
            </div>
          </div>
        ) : everyone.isError && !everyone.isFetchNextPageError ? (
          <SettingsQueryErrorState
            error={everyone.error}
            fallback='Could not load members'
            isRetrying={everyone.isFetching}
            onRetry={() => void everyone.refetch()}
            variant='inline'
          />
        ) : !hasCandidates ? (
          <p className='px-2 text-[var(--text-secondary)] text-sm'>
            You're the only member of this organization. Invite another admin before leaving.
          </p>
        ) : (
          <div className='space-y-3'>
            <p className='px-2 text-[var(--text-secondary)] text-sm'>
              As the owner, you need to hand off the organization before you can leave. Pick a
              member to become the new owner. They'll inherit billing access, seat management, and
              all owner-only permissions.{' '}
              {staysAsAdmin
                ? "Your identity provider manages your membership, so you'll stay on as an admin."
                : "You'll lose access to every shared workspace in this organization."}
              {isExemptFromDefault &&
                " The organization's default credit limit won't apply to you."}
            </p>

            {hasPaidSubscription && (
              <Banner
                variant='default'
                className='rounded-md px-3 py-2'
                textClassName='text-[var(--text-primary)]'
                actionLabel={isOpeningBillingPortal ? 'Opening...' : 'Open Stripe billing portal'}
                actionDisabled={isOpeningBillingPortal}
                onAction={onOpenBillingPortal}
                text={
                  <>
                    <span className='block'>Your payment method stays on this organization</span>
                    <span className='block text-[var(--text-secondary)]'>
                      Future charges will keep hitting the card you added. Open the Stripe billing
                      portal to remove it before you leave.
                    </span>
                  </>
                }
              />
            )}

            {portalError && <p className='px-2 text-[var(--text-error)] text-sm'>{portalError}</p>}

            <ChipInput
              icon={Search}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder='Search members...'
            />

            <div className='max-h-[280px] overflow-y-auto rounded-md border border-[var(--border-1)]'>
              {searched.isError && !searched.isFetchNextPageError ? (
                <SettingsQueryErrorState
                  error={searched.error}
                  fallback='Could not load members'
                  isRetrying={searched.isFetching}
                  onRetry={() => void searched.refetch()}
                  variant='inline'
                />
              ) : candidates.length === 0 && !searched.hasNextPage ? (
                <div className='px-3 py-4 text-center text-[var(--text-muted)] text-small'>
                  {searched.isFetching ? 'Searching…' : `No members matching “${search}”`}
                </div>
              ) : (
                <ul className='divide-y divide-[var(--border-1)]'>
                  {candidates.map((m) => {
                    const isSelected = selectedUserId === m.userId
                    return (
                      <li key={m.userId}>
                        <button
                          type='button'
                          aria-pressed={isSelected}
                          onClick={() => setSelectedMember(m)}
                          className={cn(
                            'flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors',
                            isSelected
                              ? 'bg-[var(--surface-active)]'
                              : 'hover-hover:bg-[var(--surface-hover)]'
                          )}
                        >
                          <Avatar size='xs' name={m.name} src={m.image} aria-hidden />
                          <div className='min-w-0 flex-1'>
                            <div className='flex items-center gap-2'>
                              <OverflowText
                                label={m.name}
                                className='text-[var(--text-primary)] text-small'
                              />
                              {m.role === 'admin' && (
                                <Badge variant='gray-secondary' size='sm'>
                                  Admin
                                </Badge>
                              )}
                            </div>
                            <OverflowText
                              label={m.email}
                              className='block text-[var(--text-muted)] text-caption'
                            />
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
              <SettingsListPagination {...searched} fallback='Could not load more members' />
            </div>

            {selectedMember && (removedCreditLimit !== null || selectedLimit.isError) && (
              <p className='px-2 text-[var(--text-secondary)] text-sm'>
                {removedCreditLimit !== null
                  ? `${selectedMember.name}'s limit of ${removedCreditLimit.toLocaleString()} credits`
                  : `Any credit limit set for ${selectedMember.name}`}{' '}
                will be removed, because scheduled and automated runs count toward the owner.
              </p>
            )}
          </div>
        )}

        {error && (
          <p className='px-2 text-[var(--text-error)] text-sm'>
            {getErrorMessage(error) || 'Failed to transfer ownership'}
          </p>
        )}
      </div>
    </ChipConfirmModal>
  )
}
