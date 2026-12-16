'use client'

import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import {
  type OrganizationWorkspaceDirectoryEntry,
  useRetiredWorkspaceTransfer,
} from '@/app/(product)/_lib/data/organization-workspaces'

interface TransferWorkspaceModalProps {
  organizationId: string
  /** The retired workspace to hand over; the dialog is open while this is set. */
  workspace: OrganizationWorkspaceDirectoryEntry | null
  onClose: () => void
}

/** Hands a retired workspace to a member of the organization, picked by a server-side search. */
export function TransferWorkspaceModal({
  organizationId,
  workspace,
  onClose,
}: TransferWorkspaceModalProps) {
  const transfer = useRetiredWorkspaceTransfer(organizationId)
  return (
    <Dialog
      title={workspace ? `Transfer ${workspace.name}` : 'Transfer workspace'}
      description='The member it goes to owns it, and it is active again'
      open={workspace !== null}
      onOpenChange={(next) => {
        if (next) return
        transfer.reset()
        onClose()
      }}
      confirmLabel='Transfer'
      confirmDisabled={!transfer.recipient}
      onConfirm={async () => {
        if (workspace) await transfer.run(workspace.id)
      }}
    >
      <Combobox
        label='New owner'
        searchLabel='Search members'
        placeholder='Select a member'
        options={transfer.options}
        value={transfer.recipient?.userId ?? null}
        selectedLabel={transfer.recipient?.label}
        onValueChange={transfer.select}
        onOpenChange={transfer.setOpen}
        search={{
          query: transfer.query,
          onQueryChange: (query, { reason }) => {
            if (reason !== 'item-press') transfer.setQuery(query)
          },
          hasMore: transfer.hasMore,
          loading: transfer.loading,
          error: transfer.error,
          onLoadMore: transfer.loadMore,
          onRetry: transfer.retry,
          emptyMessage: transfer.searching ? 'No members found' : 'No members',
        }}
      />
    </Dialog>
  )
}
