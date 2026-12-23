'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal } from '@sim/emcn'
import { useDisconnectPersonalOrganizationAccount } from '@/hooks/queries/organization-accounts'
import { useRemovePersonalSearchCredential } from '@/hooks/queries/personal-search-integrations'

interface AccountConnectionActionsProps {
  organizationId: string
  integrationName: string
  account: { credentialId: string; displayName: string }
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
          onClick={() => setConfirming(true)}
        >
          Disconnect
        </Chip>
      </div>
      <ChipConfirmModal
        open={confirming}
        onOpenChange={setConfirming}
        title={`Disconnect ${integrationName}`}
        text={`Removes ${account.displayName} from every ${integrationName} connection in this organization. Workflows using it lose access. You can reconnect later`}
        confirm={{
          label: 'Disconnect',
          pendingLabel: 'Disconnecting…',
          onClick: () => {
            const body = { credentialId: account.credentialId, organizationId }
            return saved ? removeSaved.mutateAsync(body) : disconnectManaged.mutateAsync(body)
          },
        }}
      />
    </>
  )
}
