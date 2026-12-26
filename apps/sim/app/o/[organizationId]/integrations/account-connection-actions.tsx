'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal, ChipModalError } from '@sim/emcn'
import { useDisconnectPersonalOrganizationAccount } from '@/hooks/queries/organization-accounts'
import { useRemovePersonalSearchCredential } from '@/hooks/queries/personal-search-integrations'

interface AccountConnectionActionsProps {
  organizationId: string
  integrationName: string
  account: { credentialId: string; displayName: string }
  /** Whether workflows can use the account too, which a custom source's never can. */
  usedByWorkflows: boolean
  /** A saved credential (Jama, Flow) is removed through Search, not the managed-account route. */
  saved: boolean
  onReconnect: () => void
  canReconnect: boolean
  connectionPending: boolean
}

/** Reconnect and Disconnect, with its confirmation, for one account. */
export function AccountConnectionActions({
  organizationId,
  integrationName,
  account,
  usedByWorkflows,
  saved,
  onReconnect,
  canReconnect,
  connectionPending,
}: AccountConnectionActionsProps) {
  const disconnectManaged = useDisconnectPersonalOrganizationAccount()
  const removeSaved = useRemovePersonalSearchCredential()
  const disconnect = saved ? removeSaved : disconnectManaged
  const [confirming, setConfirming] = useState(false)
  const pending = connectionPending || disconnect.isPending
  return (
    <>
      <div className='flex items-center gap-2'>
        <Chip
          aria-label={`Reconnect ${account.displayName}`}
          disabled={pending || !canReconnect}
          onClick={onReconnect}
        >
          Reconnect
        </Chip>
        <Chip
          aria-label={`Disconnect ${account.displayName}`}
          disabled={pending}
          onClick={() => {
            disconnect.reset()
            setConfirming(true)
          }}
        >
          Disconnect
        </Chip>
      </div>
      <ChipConfirmModal
        open={confirming}
        onOpenChange={(open) => {
          if (!disconnect.isPending) setConfirming(open)
        }}
        title={`Disconnect ${integrationName}`}
        text={
          usedByWorkflows
            ? `Disconnect ${account.displayName} from all ${integrationName} connections in this organization. Workflows using this account will also lose access. You can reconnect later.`
            : `Search and Assistant stop using ${account.displayName}. You can connect again later.`
        }
        confirm={{
          label: 'Disconnect',
          pendingLabel: 'Disconnecting',
          pending: disconnect.isPending,
          disabled: disconnect.isPending,
          onClick: () => {
            const body = { credentialId: account.credentialId, organizationId }
            const onSuccess = () => setConfirming(false)
            if (saved) removeSaved.mutate(body, { onSuccess })
            else disconnectManaged.mutate(body, { onSuccess })
          },
        }}
      >
        <ChipModalError>{disconnect.error?.message}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
