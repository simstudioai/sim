'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { DataTable, TableLabel } from '@sim/emcn/data-display'
import { EmptyState } from '@sim/emcn/empty-state'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { FailureNotice, StatusText } from '@sim/emcn/status'
import { usePersonalAccountsList } from '@/app/(product)/_lib/data/account'

const COLUMNS = [
  { key: 'name', label: 'Account', kind: 'text' },
  { key: 'service', label: 'Service', kind: 'text', showFrom: 'compact' },
  { key: 'status', label: 'Status', kind: 'status' },
] as const

type PersonalAccount = ReturnType<
  typeof usePersonalAccountsList
>['groups'][number]['accounts'][number]

/**
 * Accounts this person connected for an organization. Membership does not gate it: someone who left
 * still disconnects their own grants here, because that organization's Integrations are closed to them.
 */
export function OrganizationAccounts() {
  const list = usePersonalAccountsList()
  const [pending, setPending] = useState<PersonalAccount | null>(null)
  if (list.status === 'pending') return null
  if (list.status === 'error')
    return (
      <FailureNotice
        message={list.error ?? 'Failed to load connected accounts'}
        onRetry={list.retry}
      />
    )
  if (list.groups.length === 0)
    return <EmptyState title='No accounts connected for an organization' />
  const last = list.groups.length - 1
  return (
    <>
      {list.groups.map((group, index) => (
        <DataTable
          key={group.id}
          title={group.name}
          columns={COLUMNS}
          loadMore={index === last ? list.loadMore : undefined}
          rows={group.accounts.map((account) => ({
            id: account.id,
            values: { name: account.name, service: account.service },
            cells: {
              service: (
                <TableLabel leading={<Icon providerId={account.providerId} />}>
                  {account.service}
                </TableLabel>
              ),
              status: account.status ? (
                <StatusText label={account.status} intent='warning' />
              ) : null,
            },
            action: account.canDisconnect ? (
              <Menu
                label='Account actions'
                icon='I108'
                align='end'
                actions={[
                  {
                    id: 'disconnect',
                    label: 'Disconnect',
                    icon: 'I105',
                    destructive: true,
                    onSelect: () => setPending(account),
                  },
                ]}
              />
            ) : undefined,
          }))}
        />
      ))}
      <AlertDialog
        target={pending}
        onClose={() => setPending(null)}
        title={(account) => `Disconnect ${account.name}`}
        confirmLabel='Disconnect'
        pendingLabel='Disconnecting…'
        description={(account) =>
          `It leaves ${account.organizationName}, and workflows using it lose access`
        }
        onConfirm={(account) => list.disconnect(account.id, account.organizationId, account.name)}
      />
    </>
  )
}
