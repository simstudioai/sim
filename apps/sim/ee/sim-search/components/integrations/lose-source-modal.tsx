'use client'

import { useId, useState } from 'react'
import { Checkbox, ChipConfirmModal, ChipModalError, ChipModalField, toast } from '@sim/emcn'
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

interface LoseSourceModalProps {
  /** `remove` turns the source off for everyone; `limit` leaves it to people with a grant. */
  action: 'remove' | 'limit'
  organizationId: string
  type: LiveSearchProviderId
  onClose: () => void
}

/** Confirms a change that takes a source away from people, and offers to disconnect their accounts. */
export function LoseSourceModal({ action, organizationId, type, onClose }: LoseSourceModalProps) {
  const limiting = action === 'limit'
  const accounts = useSearchIntegrationAccounts(
    organizationId,
    type,
    limiting ? 'without_grant' : 'everyone'
  )
  const update = useUpdateSearchIntegration()
  const [disconnectAccounts, setDisconnectAccounts] = useState(false)
  const disconnectId = useId()
  const name = LIVE_SEARCH_SOURCE_TYPES.find(([source]) => source === type)?.[1].name ?? type
  const connected = accountNames(type, name)
  const people = accounts.data?.people ?? 0
  const offersDisconnect = people > 0 && accounts.data?.canDisconnect === true

  return (
    <ChipConfirmModal
      open
      defaultAction='none'
      onOpenChange={(open) => {
        if (!open && !update.isPending) onClose()
      }}
      title={limiting ? `Limit ${name} to people with a grant?` : `Remove ${name} source?`}
      text={
        people > 0
          ? `${people.toLocaleString()} ${people === 1 ? 'person' : 'people'}${limiting ? ' without a grant' : ''} ${people === 1 ? 'has' : 'have'} connected ${connected}. They won't be able to search ${connected === name ? 'it' : name}.`
          : limiting
            ? "People without a grant won't be able to search this source."
            : 'Members will no longer be able to search this source.'
      }
      confirm={{
        label: limiting ? 'Limit source' : 'Remove source',
        variant: limiting ? 'primary' : 'destructive',
        pending: update.isPending,
        disabled: accounts.isPending,
        onClick: () =>
          update.mutate(
            {
              organizationId,
              connectorType: type,
              ...(limiting ? { approved: true, audience: 'granted' } : { approved: false }),
              ...(offersDisconnect && disconnectAccounts && { disconnectAccounts }),
            },
            {
              onSuccess: () => {
                onClose()
                if (limiting) toast.success('Source settings saved')
              },
            }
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
              disabled={update.isPending}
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
        {update.error?.message ??
          (accounts.isLoadingError
            ? 'Could not check who has connected this source. Connected accounts will stay connected.'
            : undefined)}
      </ChipModalError>
    </ChipConfirmModal>
  )
}
