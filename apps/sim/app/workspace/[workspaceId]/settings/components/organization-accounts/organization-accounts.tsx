'use client'

import { useState } from 'react'
import { ActivityRow, ChipConfirmModal, toast } from '@sim/emcn'
import { Unlink } from '@sim/emcn/icons'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { PersonalOrganizationAccount } from '@/lib/api/contracts/organization-accounts'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import {
  getManagedMcpConnector,
  isManagedMcpConnectorId,
} from '@/lib/credential-groups/managed-mcp-connectors'
import { getServiceConfigByProviderId } from '@/lib/oauth/utils'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  useDisconnectPersonalOrganizationAccount,
  usePersonalOrganizationAccounts,
} from '@/hooks/queries/organization-accounts'

const STATUS_LABELS = {
  active: null,
  needs_reauth: 'Reconnect needed',
  revoked: 'Disconnected',
} as const satisfies Record<PersonalOrganizationAccount['status'], string | null>

const LOAD_ERROR = "Couldn't load connected accounts"

interface OrganizationAccountsProps {
  onBack: () => void
}

function accountService(account: PersonalOrganizationAccount) {
  if (account.kind === 'mcp') {
    if (!isManagedMcpConnectorId(account.providerId)) return null
    return {
      name: getManagedMcpConnector(account.providerId).name,
      icon: getManagedMcpConnectorIcon(account.providerId),
    }
  }
  return getServiceConfigByProviderId(account.providerId)
}

function groupByOrganization(accounts: PersonalOrganizationAccount[]) {
  const groups = new Map<string, { name: string; accounts: PersonalOrganizationAccount[] }>()
  for (const account of accounts) {
    const group = groups.get(account.organizationId)
    if (group) group.accounts.push(account)
    else groups.set(account.organizationId, { name: account.organizationName, accounts: [account] })
  }
  return [...groups.entries()].sort(([, left], [, right]) => left.name.localeCompare(right.name))
}

/**
 * The accounts this person connected for an organization. Membership does not
 * gate it: someone who left an organization still disconnects their own grants
 * here, because the organization's Integrations page is closed to them.
 */
export function OrganizationAccounts({ onBack }: OrganizationAccountsProps) {
  const accounts = usePersonalOrganizationAccounts()
  const disconnect = useDisconnectPersonalOrganizationAccount()
  const [pendingDisconnectId, setPendingDisconnectId] = useState<string | null>(null)

  const loadBlocked = isBlockingQueryError(accounts)
  const data = loadBlocked ? undefined : accounts.data
  const list = data?.pages.flatMap((page) => page.accounts) ?? []
  const pendingDisconnect =
    list.find((account) => account.credentialId === pendingDisconnectId) ?? null

  const confirmDisconnect = async () => {
    if (!pendingDisconnect) return
    await disconnect.mutateAsync({
      credentialId: pendingDisconnect.credentialId,
      organizationId: pendingDisconnect.organizationId,
    })
    toast.success(`Disconnected ${pendingDisconnect.displayName}`)
  }

  return (
    <>
      <SettingsPanel back={{ onSelect: onBack }} title='Organization accounts'>
        {accounts.error && (loadBlocked || !accounts.isFetchNextPageError) && (
          <SettingsQueryErrorState
            error={accounts.error}
            fallback={LOAD_ERROR}
            isRetrying={accounts.isFetching}
            onRetry={() => void accounts.refetch()}
          />
        )}
        {accounts.isPending || !data ? null : list.length === 0 ? (
          <SettingsList title='Connections' empty='No connections yet' />
        ) : (
          <>
            {groupByOrganization(list).map(([organizationId, group]) => (
              <SettingsList key={organizationId} title={group.name}>
                {group.accounts.map((account) => {
                  const service = accountService(account)
                  return (
                    <ActivityRow
                      key={account.credentialId}
                      readOnly
                      leading={service ? <service.icon /> : undefined}
                      title={account.displayName}
                      detail={service?.name ?? account.providerId}
                      textMetadata={STATUS_LABELS[account.status] ?? undefined}
                      actions={
                        account.status !== 'revoked' ? (
                          <SettingsRowActions
                            subject={account.displayName}
                            actions={[
                              {
                                label: 'Disconnect',
                                icon: Unlink,
                                destructive: true,
                                onSelect: () => setPendingDisconnectId(account.credentialId),
                              },
                            ]}
                          />
                        ) : undefined
                      }
                    />
                  )
                })}
              </SettingsList>
            ))}
            <SettingsListPagination
              hasNextPage={accounts.hasNextPage}
              isFetchingNextPage={accounts.isFetchingNextPage}
              isFetchNextPageError={accounts.isFetchNextPageError}
              error={accounts.error}
              fetchNextPage={accounts.fetchNextPage}
              fallback={LOAD_ERROR}
            />
          </>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={pendingDisconnect !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDisconnectId(null)
        }}
        title='Disconnect account'
        text={[
          'Disconnecting ',
          { text: pendingDisconnect?.displayName ?? 'this account', bold: true },
          ' removes it from ',
          { text: pendingDisconnect?.organizationName ?? 'the organization', bold: true },
          '. ',
          'Workflows using this account lose access',
        ]}
        confirm={{
          label: 'Disconnect',
          onClick: confirmDisconnect,
          pendingLabel: 'Disconnecting…',
        }}
      />
    </>
  )
}
