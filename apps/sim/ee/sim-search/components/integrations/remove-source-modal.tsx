'use client'

import { useId, useState } from 'react'
import { Checkbox, ChipConfirmModal, ChipModalError } from '@sim/emcn'
import { connectorDisplayName } from '@/lib/knowledge/connectors/search-connectors'
import {
  useSearchIntegrationAccounts,
  useUpdateSearchIntegration,
} from '@/ee/sim-search/hooks/search-integrations'

interface RemoveSourceModalProps {
  organizationId: string
  type: string
  onClose: () => void
}

export function RemoveSourceModal({ organizationId, type, onClose }: RemoveSourceModalProps) {
  const accounts = useSearchIntegrationAccounts(organizationId, type)
  const remove = useUpdateSearchIntegration()
  const [disconnectAccounts, setDisconnectAccounts] = useState(false)
  const disconnectId = useId()
  const name = connectorDisplayName(type)
  const people = accounts.data?.people ?? 0

  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose()
      }}
      title={`Remove ${name} source?`}
      text={
        people > 0
          ? `${people === 1 ? '1 person has' : `${people.toLocaleString()} people have`} connected ${name}. They won't be able to search it.`
          : 'Members will no longer be able to search this source.'
      }
      confirm={{
        label: 'Remove source',
        variant: 'destructive',
        pending: remove.isPending,
        disabled: accounts.isPending,
        onClick: () =>
          remove.mutate(
            {
              organizationId,
              connectorType: type,
              approved: false,
              ...(disconnectAccounts && { disconnectAccounts }),
            },
            { onSuccess: onClose }
          ),
      }}
    >
      {people > 0 && (
        <div className='flex items-start gap-2 px-2 text-sm text-[var(--text-body)]'>
          <Checkbox
            id={disconnectId}
            className='mt-0.5'
            checked={disconnectAccounts}
            disabled={remove.isPending}
            onCheckedChange={(checked) => setDisconnectAccounts(checked === true)}
          />
          <label htmlFor={disconnectId}>
            Also disconnect their accounts. Chat and workflows will stop using them too, and
            they&apos;ll need to reconnect to get them back.
          </label>
        </div>
      )}
      <ChipModalError>
        {remove.error?.message ??
          (accounts.isError
            ? 'Could not check who has connected this source. Connected accounts will stay connected.'
            : undefined)}
      </ChipModalError>
    </ChipConfirmModal>
  )
}
