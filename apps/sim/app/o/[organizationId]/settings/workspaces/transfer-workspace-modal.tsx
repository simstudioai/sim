'use client'

import { useState } from 'react'
import {
  ChipCombobox,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  type ComboboxOption,
} from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  useOrganizationMemberSearch,
  useTransferRetiredWorkspace,
} from '@/hooks/queries/organization-workspaces'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

interface Recipient {
  userId: string
  label: string
}

interface TransferWorkspaceModalProps {
  organizationId: string
  workspace: { id: string; name: string }
  onClose: () => void
  onTransferred: () => void
}

/** Hands a retired workspace to a member of the organization, picked by a server-side search. */
export function TransferWorkspaceModal({
  organizationId,
  workspace,
  onClose,
  onTransferred,
}: TransferWorkspaceModalProps) {
  const [recipient, setRecipient] = useState<Recipient | null>(null)
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const members = useOrganizationMemberSearch(organizationId, term, { enabled: open })
  const transfer = useTransferRetiredWorkspace()

  const waiting = search.trim() !== term || members.isPlaceholderData
  const matches: Recipient[] =
    waiting || members.isRefetchError
      ? []
      : (members.data?.pages ?? []).flatMap((page) =>
          page.data.map((row) => ({
            userId: row.userId,
            label: [row.userName, row.userEmail].filter(Boolean).join(' · ') || row.userId,
          }))
        )
  const options: ComboboxOption[] = matches.map((match) => ({
    value: match.userId,
    label: match.label,
  }))
  if (recipient && !matches.some((match) => match.userId === recipient.userId))
    options.unshift({ value: recipient.userId, label: recipient.label, hidden: true })

  const close = () => {
    if (!transfer.isPending) onClose()
  }

  return (
    <ChipModal
      open
      size='sm'
      srTitle='Transfer workspace'
      dismissDisabled={transfer.isPending}
      onOpenChange={(next) => !next && close()}
    >
      <ChipModalHeader onClose={close} closeDisabled={transfer.isPending}>
        Transfer {workspace.name}
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField type='custom' title='New owner' required submitOnEnter={false}>
          {(aria) => (
            <ChipCombobox
              {...aria}
              options={options}
              value={recipient?.userId ?? ''}
              onChange={(value) => {
                const match = matches.find((candidate) => candidate.userId === value)
                if (match) setRecipient(match)
              }}
              placeholder='Select member'
              aria-label='New owner'
              searchable
              searchMode='server'
              searchMaxLength={200}
              onSearchChange={setSearch}
              onOpenChange={setOpen}
              searchPlaceholder='Search members…'
              isLoading={waiting || (members.isFetching && !members.isFetchingNextPage)}
              hasMore={members.hasNextPage && !waiting}
              isLoadingMore={members.isFetchingNextPage}
              onLoadMore={() => void members.fetchNextPage()}
              error={
                members.error && getUserFacingErrorMessage(members.error, "Couldn't load members")
              }
              emptyMessage={term ? 'No matching members' : 'No members'}
              disabled={transfer.isPending}
              dropdownWidth='trigger'
              align='start'
              className='w-full'
            />
          )}
        </ChipModalField>
        <ChipModalError>
          {transfer.error &&
            getUserFacingErrorMessage(transfer.error, "Couldn't transfer workspace. Try again")}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        cancelDisabled={transfer.isPending}
        primaryAction={{
          label: transfer.isPending ? 'Transferring…' : 'Transfer',
          disabled: transfer.isPending || !recipient,
          onClick: () => {
            if (!recipient) return
            transfer.mutate(
              { organizationId, workspaceId: workspace.id, userId: recipient.userId },
              { onSuccess: onTransferred }
            )
          },
        }}
      />
    </ChipModal>
  )
}
