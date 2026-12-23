'use client'

import { useState } from 'react'
import { ChipConfirmModal, RowActionsMenu } from '@sim/emcn'
import { Plus, RefreshCw, Unlink, Wrench } from '@sim/emcn/icons'
import type { ViewerSearchSourceAccount } from '@/lib/api/contracts/knowledge/connectors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useDisconnectPersonalOrganizationAccount } from '@/hooks/queries/organization-accounts'

interface AccountActionsMenuProps {
  organizationId: string
  integrationName: string
  accounts: ViewerSearchSourceAccount[]
  onConnect?: () => void
  onReconnect: (credentialId: string) => void
  connectionPending: boolean
  connecting: boolean
  connectionReady: boolean
  permissionAccountIds: readonly string[]
  reconnectAccountIds: readonly string[]
}

export function AccountActionsMenu({
  organizationId,
  integrationName,
  accounts,
  onConnect,
  onReconnect,
  connectionPending,
  connecting,
  connectionReady,
  permissionAccountIds,
  reconnectAccountIds,
}: AccountActionsMenuProps) {
  const disconnect = useDisconnectPersonalOrganizationAccount()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = accounts.find((account) => account.credentialId === selectedId)
  const permissionAccounts = accounts.filter((account) =>
    permissionAccountIds.includes(account.credentialId)
  )
  const suffix = (account: ViewerSearchSourceAccount) =>
    accounts.length > 1 ? ` · ${account.displayName}` : ''
  const pending = connectionPending || disconnect.isPending
  if (!accounts.length && !onConnect) return null

  return (
    <>
      <RowActionsMenu
        label={`Actions for ${integrationName}`}
        actions={() => [
          ...permissionAccounts.map((account) => ({
            id: `permissions-${account.credentialId}`,
            label: `Tool permissions${suffix(account)}`,
            icon: Wrench,
            href: organizationRoutes(organizationId).accountToolPermissions(account.credentialId),
          })),
          ...accounts.map((account) => ({
            id: `reconnect-${account.credentialId}`,
            label: `Reconnect${suffix(account)}`,
            icon: RefreshCw,
            disabled: pending || !reconnectAccountIds.includes(account.credentialId),
            onSelect: () => onReconnect(account.credentialId),
          })),
          onConnect && {
            label: connecting ? 'Connecting…' : accounts.length ? 'Add account' : 'Connect',
            icon: Plus,
            disabled: pending || !connectionReady,
            separatorBefore: true,
            onSelect: onConnect,
          },
          ...accounts.map((account) => ({
            id: `disconnect-${account.credentialId}`,
            label: `Disconnect${suffix(account)}`,
            icon: Unlink,
            destructive: true,
            disabled: pending,
            onSelect: () => setSelectedId(account.credentialId),
          })),
        ]}
      />
      <ChipConfirmModal
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null)
        }}
        title={`Disconnect ${integrationName}`}
        text={`Workflows using ${selected?.displayName ?? integrationName} lose access. You can reconnect later`}
        confirm={{
          label: 'Disconnect',
          pendingLabel: 'Disconnecting…',
          onClick: () =>
            selected &&
            disconnect.mutateAsync({ credentialId: selected.credentialId, organizationId }),
        }}
      />
    </>
  )
}
