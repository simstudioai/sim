'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSurface,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import {
  assistantAccountOptions,
  assistantSearchSourceForProvider,
  CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT,
  getCredentialGroupProviderId,
  getCredentialGroupProviderService,
  type OrganizationAccountsSettings,
  type SearchIntegrationStatus,
  useAssistantAppActions,
  usePersonalAccountDisconnect,
} from '@/app/(product)/_lib/data/search-sources'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

type ViewerSearchSourceAccount = NonNullable<OrganizationAccountsSettings['viewerAccounts']>[number]

interface AssistantAppsProps {
  organizationId: string
  search: string
  data: OrganizationAccountsSettings
  policies: SearchIntegrationStatus[] | undefined
}

/** Apps without a Search connector use the same personal enrollment and approval controls. */
export function AssistantApps({ organizationId, search, data, policies }: AssistantAppsProps) {
  const actions = useAssistantAppActions(organizationId)
  const group = data.credentialGroup
  const { providers, visible } = assistantAccountOptions(data, search)
  const query = search.trim().toLowerCase()
  const available = providers.filter(
    (provider) =>
      getCredentialGroupProviderService(provider).name.toLowerCase().includes(query) &&
      data.availableProviders.includes(provider) &&
      !group?.options.some((option) => option.provider === provider)
  )
  if (!visible.length && !available.length) return null
  return (
    <>
      <SettingsList
        title='Assistant apps'
        empty={query ? 'No matching Assistant apps' : 'No Assistant apps yet'}
      >
        {visible.map((option) => {
          const service = getCredentialGroupProviderService(option.provider)
          const accounts = (data.viewerAccounts ?? []).filter(
            (account) => account.optionId === option.id
          )
          const source = assistantSearchSourceForProvider(
            getCredentialGroupProviderId(option.provider)
          )
          const policy = policies?.find((entry) => entry.connectorType === source)
          const ready =
            group?.status === 'active' &&
            option.status === 'active' &&
            option.configurationStatus === 'ready' &&
            providers.includes(option.provider) &&
            data.availableProviders.includes(option.provider) &&
            (!source || (policy?.approved === true && policy.available !== false))
          return (
            <ActivityRow
              key={option.id}
              density='comfortable'
              readOnly
              leading={<Icon providerId={option.provider} />}
              title={service.name}
              detail={
                accounts.length
                  ? accounts.map((account) => account.displayName).join(', ')
                  : source && !policies
                    ? undefined
                    : ready
                      ? 'No account connected'
                      : 'Connections unavailable'
              }
              actions={
                <AccountActions
                  organizationId={organizationId}
                  integrationName={service.name}
                  accounts={accounts}
                  onConnect={
                    accounts.length < CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT
                      ? () => actions.connect(option.id)
                      : undefined
                  }
                  onReconnect={actions.reconnect}
                  connectionPending={actions.connectionPending}
                  connecting={actions.connectingOptionId === option.id}
                  connectionReady={ready}
                  reconnectAccountIds={ready ? accounts.map((account) => account.credentialId) : []}
                  permissionAccountIds={
                    data.assistantProviders.includes(option.provider)
                      ? accounts.map((account) => account.credentialId)
                      : []
                  }
                />
              }
            />
          )
        })}
      </SettingsList>
      {available.length > 0 && (
        <SettingsSurface>
          <SettingsRow
            label='New Assistant app'
            description='Approve an app members connect their own accounts to'
          >
            <Combobox
              label='Add Assistant app'
              labelHidden
              searchLabel='Search apps'
              placeholder='Add app'
              value={null}
              disabled={actions.adding}
              options={available.map((provider) => ({
                value: provider,
                label: getCredentialGroupProviderService(provider).name,
              }))}
              onValueChange={(value) => {
                const provider = available.find((candidate) => candidate === value)
                if (provider && provider !== 'slack') actions.add(provider)
              }}
            />
          </SettingsRow>
        </SettingsSurface>
      )}
    </>
  )
}

interface AccountActionsProps {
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

function AccountActions({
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
}: AccountActionsProps) {
  const disconnect = usePersonalAccountDisconnect(organizationId)
  const surface = useSurfaceScope()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = accounts.find((account) => account.credentialId === selectedId)
  const permissionAccounts = accounts.filter((account) =>
    permissionAccountIds.includes(account.credentialId)
  )
  const pending = connectionPending || disconnect.pending
  const suffix = (account: ViewerSearchSourceAccount) =>
    accounts.length > 1 ? ` · ${account.displayName}` : ''
  if (!accounts.length && !onConnect) return null
  return (
    <>
      {permissionAccounts.map((account) => (
        <Button
          iconLeft='list-checked'
          key={account.credentialId}
          href={surfaceHref(
            surface,
            `/connect/accounts/${encodeURIComponent(account.credentialId)}`
          )}
        >
          {`Tool permissions${suffix(account)}`}
        </Button>
      ))}
      <Menu
        label='Integration actions'
        icon='I108'
        actions={[
          ...accounts.map((account) => ({
            id: `reconnect-${account.credentialId}`,
            label: `Reconnect${suffix(account)}`,
            icon: 'I065' as const,
            disabled: pending || !reconnectAccountIds.includes(account.credentialId),
            onSelect: () => onReconnect(account.credentialId),
          })),
          ...(onConnect
            ? [
                {
                  id: 'connect',
                  label: connecting ? 'Connecting' : accounts.length ? 'Add account' : 'Connect',
                  icon: accounts.length ? ('I074' as const) : ('I070' as const),
                  disabled: pending || !connectionReady,
                  separatorBefore: accounts.length > 0,
                  onSelect: onConnect,
                },
              ]
            : []),
          ...accounts.map((account, index) => ({
            id: `disconnect-${account.credentialId}`,
            label: `Disconnect${suffix(account)}`,
            icon: 'I105' as const,
            destructive: true,
            disabled: pending,
            separatorBefore: index === 0,
            onSelect: () => {
              disconnect.reset()
              setSelectedId(account.credentialId)
            },
          })),
        ]}
      />
      {selected && (
        <AlertDialog
          target
          onClose={() => setSelectedId(null)}
          title={`Disconnect ${integrationName}`}
          confirmLabel='Disconnect'
          pendingLabel='Disconnecting…'
          onConfirm={() => disconnect.disconnect(selected.credentialId)}
        >
          <Muted>
            {`Disconnect ${selected.displayName} from this organization. Workflows using this account will also lose access. You can reconnect later.`}
          </Muted>
        </AlertDialog>
      )}
    </>
  )
}
