'use client'

import { useId, useState } from 'react'
import { Checkbox, ChipConfirmModal, ChipModalError, ChipModalField } from '@sim/emcn'
import { LIVE_SEARCH_SOURCE_TYPES } from '@/lib/knowledge/live/source-catalog'
import {
  LIVE_SEARCH_PROVIDER_CATALOG,
  type LiveSearchProviderId,
} from '@/lib/knowledge/search/live-provider-catalog'
import { getServiceConfigByProviderId } from '@/lib/oauth/utils'
import {
  useSearchIntegrationAccounts,
  useUpdateSearchIntegration,
} from '@/ee/sim-search/hooks/search-integrations'

/** Google Drive also searches Docs and Sheets accounts, so each one people can connect is named. */
function accountNames(type: LiveSearchProviderId, name: string): string {
  const names = new Set(
    LIVE_SEARCH_PROVIDER_CATALOG[type].credentialProviderIds.map(
      (id) => getServiceConfigByProviderId(id)?.name ?? name
    )
  )
  return names.size > 1
    ? new Intl.ListFormat('en', { type: 'disjunction' }).format([...names])
    : name
}

interface RemoveSourceModalProps {
  organizationId: string
  type: LiveSearchProviderId
  onClose: () => void
}

export function RemoveSourceModal({ organizationId, type, onClose }: RemoveSourceModalProps) {
  const accounts = useSearchIntegrationAccounts(organizationId, type)
  const remove = useUpdateSearchIntegration()
  const [disconnectAccounts, setDisconnectAccounts] = useState(false)
  const disconnectId = useId()
  const name = LIVE_SEARCH_SOURCE_TYPES.find(([source]) => source === type)?.[1].name ?? type
  const connected = accountNames(type, name)
  const people = accounts.data?.people ?? 0
  const offersDisconnect = people > 0 && accounts.data?.canDisconnect === true

  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose()
      }}
      title={`Remove ${name} source?`}
      text={
        people > 0
          ? `${people === 1 ? '1 person has' : `${people.toLocaleString()} people have`} connected ${connected}. They won't be able to search ${connected === name ? 'it' : name}.`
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
              ...(offersDisconnect && disconnectAccounts && { disconnectAccounts }),
            },
            { onSuccess: onClose }
          ),
      }}
    >
      {offersDisconnect && (
        <ChipModalField type='custom' title='Accounts'>
          <div className='flex items-start gap-2'>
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
        </ChipModalField>
      )}
      <ChipModalError>
        {remove.error?.message ??
          (accounts.isLoadingError
            ? 'Could not check who has connected this source. Connected accounts will stay connected.'
            : undefined)}
      </ChipModalError>
    </ChipConfirmModal>
  )
}
