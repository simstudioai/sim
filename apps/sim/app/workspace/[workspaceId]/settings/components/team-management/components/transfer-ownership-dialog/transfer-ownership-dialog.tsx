'use client'

import { useMemo, useState } from 'react'
import {
  Banner,
  ChipCombobox,
  ChipConfirmModal,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  type ComboboxOption,
} from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { QueryLoadError } from '@/components/resource-states'
import {
  getUserFacingErrorMessage,
  isBlockingQueryError,
  readableData,
} from '@/lib/api/client/errors'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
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
  portalError,
  hasPaidSubscription,
  isOpeningBillingPortal,
  onConfirm,
  onOpenBillingPortal,
}: TransferOwnershipDialogProps) {
  const [search, setSearch] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  /** Kept whole, so the pick and its credit-limit notice survive a search that hides it. */
  const [selectedMember, setSelectedMember] = useState<RosterMember | null>(null)
  const selectedUserId = selectedMember?.userId ?? null
  const { hosted } = useDeploymentShape()
  /** Whether anyone could take over at all, read without the search so it does not flicker. */
  const everyone = useOrganizationRoster(organizationId, '', { enabled: open })
  const searchTerm = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const searched = useOrganizationRoster(organizationId, searchTerm, {
    enabled: open && pickerOpen,
  })
  const waiting = search.trim() !== searchTerm || searched.isPlaceholderData
  const everyoneBlocked = isBlockingQueryError(everyone)
  const everyoneData = readableData(everyone)
  const members = (waiting || searched.isRefetchError ? undefined : searched.data)?.members ?? []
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

  const options: ComboboxOption[] = candidates.map((member) => ({
    value: member.userId,
    label: [member.name, member.email].filter(Boolean).join(' · '),
  }))
  if (selectedMember && !candidates.some((member) => member.userId === selectedMember.userId))
    options.unshift({
      value: selectedMember.userId,
      label: [selectedMember.name, selectedMember.email].filter(Boolean).join(' · '),
      hidden: true,
    })

  const hasCandidates =
    (everyoneData !== undefined && everyone.hasNextPage) ||
    (everyoneData?.members ?? []).some((member) => isCandidate(member, currentUserId))

  const handleClose = (next: boolean) => {
    if (!next) {
      setSearch('')
      setPickerOpen(false)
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
      title='Transfer ownership'
      defaultAction='none'
      confirm={{
        label: staysAsAdmin ? 'Transfer' : 'Transfer & leave',
        onClick: handleConfirm,
        pendingLabel: 'Transferring…',
        disabled:
          !selectedUserId ||
          !hasCandidates ||
          isLoadingMembers ||
          ownLimit.isLoading ||
          selectedLimit.isLoading,
        disabledReason:
          isLoadingMembers || everyoneBlocked
            ? "Members haven't loaded"
            : !hasCandidates
              ? 'Invite someone first'
              : !selectedUserId
                ? 'Select the new owner'
                : ownLimit.isLoading || selectedLimit.isLoading
                  ? "Credit limits haven't loaded"
                  : undefined,
      }}
    >
      <div className='flex flex-col gap-4'>
        {everyone.error && (everyoneBlocked || !everyone.isFetchNextPageError) && (
          <QueryLoadError query={everyone} fallback="Couldn't load members" />
        )}
        {isLoadingMembers || !everyoneData ? null : !hasCandidates ? (
          <ChipModalDescription>
            You're the only member of this organization; invite someone before transferring
            ownership
          </ChipModalDescription>
        ) : (
          <div className='space-y-3'>
            <ChipModalDescription>
              The new owner gets billing, seat management and every owner permission, and{' '}
              {staysAsAdmin
                ? 'you stay on as an admin'
                : 'you lose access to every shared workspace in this organization'}
              {isExemptFromDefault && ", outside the organization's default credit limit"}
            </ChipModalDescription>

            {hasPaidSubscription && (
              <Banner
                variant='default'
                className='rounded-md px-3 py-2'
                textClassName='text-[var(--text-primary)]'
                actionLabel={isOpeningBillingPortal ? 'Opening…' : 'Open Stripe billing portal'}
                actionDisabled={isOpeningBillingPortal}
                onAction={onOpenBillingPortal}
                text={
                  <>
                    <span className='block'>Your payment method stays on this organization</span>
                    <span className='block text-[var(--text-muted)]'>
                      Future charges go to the card you added
                      {!staysAsAdmin && '. Remove it in Stripe before you leave'}
                    </span>
                  </>
                }
              />
            )}

            <ChipModalField type='custom' title='New owner' required submitOnEnter={false}>
              {(aria) => (
                <ChipCombobox
                  {...aria}
                  options={options}
                  value={selectedUserId ?? ''}
                  onChange={(value) => {
                    const match = candidates.find((member) => member.userId === value)
                    if (match) setSelectedMember(match)
                  }}
                  placeholder='Select member'
                  aria-label='New owner'
                  searchable
                  searchMode='server'
                  searchMaxLength={200}
                  onSearchChange={setSearch}
                  onOpenChange={setPickerOpen}
                  searchPlaceholder='Search members…'
                  isLoading={waiting || (searched.isFetching && !searched.isFetchingNextPage)}
                  hasMore={searched.hasNextPage && !waiting}
                  isLoadingMore={searched.isFetchingNextPage}
                  onLoadMore={() => void searched.fetchNextPage()}
                  error={
                    searched.error
                      ? getUserFacingErrorMessage(searched.error, "Couldn't load members")
                      : undefined
                  }
                  emptyMessage={searchTerm ? 'No matching members' : 'No members'}
                  dropdownWidth='trigger'
                  align='start'
                  className='w-full'
                />
              )}
            </ChipModalField>

            {selectedMember && (removedCreditLimit !== null || selectedLimit.isError) && (
              <ChipModalDescription>
                {removedCreditLimit !== null
                  ? `${selectedMember.name}'s limit of ${formatCount(removedCreditLimit)} credits`
                  : `Any credit limit set for ${selectedMember.name}`}{' '}
                is removed, because scheduled and automated runs count toward the owner
              </ChipModalDescription>
            )}

            <ChipModalError>{portalError}</ChipModalError>
          </div>
        )}
      </div>
    </ChipConfirmModal>
  )
}
