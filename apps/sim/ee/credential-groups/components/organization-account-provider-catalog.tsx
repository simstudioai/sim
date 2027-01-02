'use client'

import { useState } from 'react'
import {
  ActivityRow,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalHeader,
  SearchField,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import type { OrganizationAccountsSettings } from '@/lib/api/contracts/organization-accounts'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import {
  type CatalogManagedMcpConnectorId,
  isCatalogManagedMcpConnector,
  MANAGED_MCP_CONNECTOR_IDS,
  MANAGED_MCP_CONNECTORS,
  type ManagedMcpConnectorId,
} from '@/lib/credential-groups/managed-mcp-connectors'
import {
  type CredentialGroupProvider,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'
import { BUSY_DISABLED_REASON } from '@/components/settings/settings-header'

export type OrganizationAccountProviderChoice =
  | { kind: 'oauth'; provider: CredentialGroupProvider }
  | { kind: 'mcp'; connectorId: ManagedMcpConnectorId }

/** A managed MCP connector's list name, marking the ones members connect with their own account. */
export function managedMcpConnectorLabel(connectorId: ManagedMcpConnectorId): string {
  const { name } = MANAGED_MCP_CONNECTORS[connectorId]
  return connectorId === 'hubspot' || connectorId === 'zoom' ? `${name} (member access)` : name
}

/** A choice the catalog offers; an import-only connector can be removed here but never added. */
export type OrganizationAccountProviderAddChoice =
  | Exclude<OrganizationAccountProviderChoice, { kind: 'mcp' }>
  | { kind: 'mcp'; connectorId: CatalogManagedMcpConnectorId }

interface OrganizationAccountProviderCatalogProps {
  group: NonNullable<OrganizationAccountsSettings['credentialGroup']>
  availableProviders: CredentialGroupProvider[]
  availableMcpConnectors?: readonly ManagedMcpConnectorId[]
  pending: boolean
  error: string | undefined
  onClose: () => void
  onAdd: (choice: OrganizationAccountProviderAddChoice) => void
}

export function OrganizationAccountProviderCatalog({
  group,
  availableProviders,
  availableMcpConnectors = MANAGED_MCP_CONNECTOR_IDS,
  pending,
  error,
  onClose,
  onAdd,
}: OrganizationAccountProviderCatalogProps) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const providers = [
    ...availableProviders
      .filter((provider) => !group.options.some((option) => option.provider === provider))
      .map((provider) => ({
        ...getCredentialGroupProviderService(provider),
        choice: { kind: 'oauth', provider } as const,
      })),
    ...availableMcpConnectors
      .filter(isCatalogManagedMcpConnector)
      .filter(
        (id) =>
          !group.mcpServers.some(
            (server) => server.managedConnectorId === id && (id !== 'databricks' || server.enabled)
          )
      )
      .map((connectorId) => ({
        name: managedMcpConnectorLabel(connectorId),
        icon: getManagedMcpConnectorIcon(connectorId),
        choice: { kind: 'mcp', connectorId } as const,
      })),
  ]
    .filter((provider) => provider.name.toLowerCase().includes(query))
    .sort((left, right) => left.name.localeCompare(right.name))

  return (
    <ChipModal
      open
      srTitle='Add integration'
      dismissDisabled={pending}
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <ChipModalHeader onClose={onClose} closeDisabled={pending}>
        Add integration
      </ChipModalHeader>
      <ChipModalBody className='h-120 max-h-[70dvh] flex-none overflow-hidden'>
        <div className='shrink-0'>
          <SearchField placeholder='Search integrations…' value={search} onChange={setSearch} />
        </div>
        <div className='-mx-2 min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto px-2'>
          <SettingsList
            empty={query ? 'No matching integrations' : 'All available integrations are added'}
          >
            {providers.map(({ name, icon: Icon, choice }) => (
              <ActivityRow
                key={
                  choice.kind === 'oauth' ? `oauth:${choice.provider}` : `mcp:${choice.connectorId}`
                }
                readOnly
                leading={<Icon />}
                title={name}
                actions={
                  <SettingsRowActions
                    subject={name}
                    actions={[
                      {
                        label: 'Add',
                        icon: Plus,
                        primary: true,
                        disabled: pending,
                        disabledReason: BUSY_DISABLED_REASON,
                        onSelect: () => onAdd(choice),
                      },
                    ]}
                  />
                }
              />
            ))}
          </SettingsList>
        </div>
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
    </ChipModal>
  )
}
