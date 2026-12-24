'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow, Badge, ChipConfirmModal, EmptyLine, toast } from '@sim/emcn'
import { Plus, RefreshCw } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type { OrganizationAccountsSettings } from '@/lib/api/contracts/organization-accounts'
import { buildCredentialGroupConnectUrl } from '@/lib/credential-groups/connect-url'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import {
  MANAGED_MCP_CONNECTORS,
  type ManagedMcpConnectorId,
} from '@/lib/credential-groups/managed-mcp-connectors'
import { getOrganizationAccountUpdateOptions } from '@/lib/credential-groups/organization-account-options'
import {
  type CredentialGroupProvider,
  getCredentialGroupProviderId,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'
import {
  copyLinkAction,
  copyWithToast,
  deleteAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  credentialGroupProviderSearchParam,
  credentialGroupProviderSearchUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import {
  type RowAction,
  SettingsRowActions,
} from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { DatabricksMcpConnectorModal } from '@/ee/credential-groups/components/databricks-mcp-connector-modal'
import { HexMcpConnectorModal } from '@/ee/credential-groups/components/hex-mcp-connector-modal'
import {
  type OrganizationAccountProviderAddChoice,
  OrganizationAccountProviderCatalog,
  type OrganizationAccountProviderChoice,
} from '@/ee/credential-groups/components/organization-account-provider-catalog'
import { SlackManagedUsersModal } from '@/ee/credential-groups/components/slack-managed-users-modal'
import {
  useAddOrganizationAccountMcpProvider,
  useRemoveOrganizationAccountMcpProvider,
  useUpdateOrganizationAccounts,
} from '@/hooks/queries/organization-accounts'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

/**
 * Copies the stable connect URL for one integration. The URL carries no secret: whoever opens it
 * signs in and only reaches their own enrollment.
 */
function copyConnectLink(publicId: string, provider: CredentialGroupProvider) {
  void copyWithToast(
    buildCredentialGroupConnectUrl({ publicId, provider: getCredentialGroupProviderId(provider) }),
    'link'
  )
}

interface OrganizationAccountProvidersProps {
  organizationId: string
  group: NonNullable<OrganizationAccountsSettings['credentialGroup']>
  availableProviders: CredentialGroupProvider[]
  availableMcpConnectors?: readonly ManagedMcpConnectorId[]
  /** People's connections needing a reconnect, keyed by integration row id. */
  needsReconnectCounts?: Readonly<Record<string, number>>
  /** The page's view tabs, drawn under its title. */
  tabs?: ReactNode
}

export function OrganizationAccountProviders({
  organizationId,
  group,
  availableProviders,
  availableMcpConnectors,
  needsReconnectCounts,
  tabs,
}: OrganizationAccountProvidersProps) {
  const [searchTerm, setSearchParam] = useQueryState(credentialGroupProviderSearchParam.key, {
    ...credentialGroupProviderSearchParam.parser,
    ...credentialGroupProviderSearchUrlKeys,
  })
  const setSearchTerm = useDebouncedSearchSetter(setSearchParam)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [removing, setRemoving] = useState<OrganizationAccountProviderChoice | null>(null)
  const [slackOpen, setSlackOpen] = useState(false)
  const [databricksOpen, setDatabricksOpen] = useState(false)
  const [hexOpen, setHexOpen] = useState(false)
  const [reapplyOpen, setReapplyOpen] = useState(false)
  const update = useUpdateOrganizationAccounts()
  const addMcp = useAddOrganizationAccountMcpProvider()
  const removeMcp = useRemoveOrganizationAccountMcpProvider()
  const pending = update.isPending || addMcp.isPending || removeMcp.isPending
  const options = getOrganizationAccountUpdateOptions(group)
  const reapplyConfiguration = async () => {
    await update.mutateAsync({ organizationId, groupId: group.id, update: { options } })
    toast.success('App configuration re-applied')
  }
  const addProvider = (choice: OrganizationAccountProviderAddChoice) => {
    if (choice.kind === 'mcp') {
      if (choice.connectorId === 'databricks') {
        setCatalogOpen(false)
        setDatabricksOpen(true)
        return
      }
      if (choice.connectorId === 'hex') {
        setCatalogOpen(false)
        setHexOpen(true)
        return
      }
      addMcp.mutate(
        { organizationId, connectorId: choice.connectorId },
        {
          onSuccess: () => {
            setCatalogOpen(false)
            toast.success(`${MANAGED_MCP_CONNECTORS[choice.connectorId].name} added`)
          },
        }
      )
      return
    }
    const { provider } = choice
    if (provider === 'slack') {
      setCatalogOpen(false)
      setSlackOpen(true)
      return
    }
    const service = getCredentialGroupProviderService(provider)
    update.mutate(
      {
        organizationId,
        groupId: group.id,
        update: { options: [...options, { provider, label: service.name, required: false }] },
      },
      {
        onSuccess: () => {
          setCatalogOpen(false)
          toast.success(`${service.name} added`)
        },
      }
    )
  }
  const removeProvider = async () => {
    if (!removing) return
    if (removing.kind === 'mcp') {
      await removeMcp.mutateAsync({ organizationId, connectorId: removing.connectorId })
    } else {
      await update.mutateAsync({
        organizationId,
        groupId: group.id,
        update: { options: options.filter((option) => option.provider !== removing.provider) },
      })
    }
    toast.success('Integration removed')
  }
  const rows = [
    ...group.options.map((option) => {
      const service = getCredentialGroupProviderService(option.provider)
      return {
        id: option.id,
        name: service.name,
        icon: service.icon,
        configure: option.provider === 'slack' ? () => setSlackOpen(true) : undefined,
        copyLink:
          option.status === 'active'
            ? () => copyConnectLink(group.publicId, option.provider)
            : undefined,
        choice: { kind: 'oauth', provider: option.provider } as const,
      }
    }),
    ...group.mcpServers
      .filter((server) => server.managedConnectorId !== 'databricks' || server.enabled)
      .map((server) => ({
        id: server.id,
        name:
          server.managedConnectorId === 'hubspot' || server.managedConnectorId === 'zoom'
            ? `${MANAGED_MCP_CONNECTORS[server.managedConnectorId].name} (member access)`
            : MANAGED_MCP_CONNECTORS[server.managedConnectorId].name,
        icon: getManagedMcpConnectorIcon(server.managedConnectorId),
        configure:
          server.managedConnectorId === 'databricks'
            ? () => setDatabricksOpen(true)
            : server.managedConnectorId === 'hex'
              ? () => setHexOpen(true)
              : undefined,
        copyLink: undefined,
        choice: { kind: 'mcp', connectorId: server.managedConnectorId } as const,
      })),
  ].sort((left, right) => left.name.localeCompare(right.name))
  const normalizedSearch = searchTerm.trim().toLowerCase()
  const visibleRows = rows.filter((row) => row.name.toLowerCase().includes(normalizedSearch))
  const error = update.error ?? addMcp.error ?? removeMcp.error
  const removingName = removing
    ? removing.kind === 'oauth'
      ? getCredentialGroupProviderService(removing.provider).name
      : MANAGED_MCP_CONNECTORS[removing.connectorId].name
    : ''

  const panelActions: SettingsAction[] = [
    ...(options.length > 0
      ? [
          {
            label: 'Re-apply app configuration',
            icon: RefreshCw,
            disabled: pending,
            onSelect: () => setReapplyOpen(true),
          },
        ]
      : []),
    {
      label: 'Add integration',
      icon: Plus,
      variant: 'primary',
      disabled: pending,
      onSelect: () => {
        update.reset()
        addMcp.reset()
        removeMcp.reset()
        setCatalogOpen(true)
      },
    },
  ]

  return (
    <SettingsPanel
      tabs={tabs}
      search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search integrations…' }}
      actions={panelActions}
    >
      {normalizedSearch && visibleRows.length === 0 ? (
        <EmptyLine>No matching integrations</EmptyLine>
      ) : (
        <SettingsList empty='No integrations yet'>
          {visibleRows.map(({ id, name, icon: Icon, configure, copyLink, choice }) => {
            const reconnectCount = needsReconnectCounts?.[id] ?? 0
            const rowActions: RowAction[] = [
              deleteAction(() => setRemoving(choice), { label: 'Remove', disabled: pending }),
              ...(copyLink ? [copyLinkAction(copyLink)] : []),
            ]
            const shared = {
              leading: <Icon />,
              title: name,
              textMetadata:
                reconnectCount > 0 ? (
                  <Badge variant='amber' dot>
                    {reconnectCount} {reconnectCount === 1 ? 'needs' : 'need'} reconnect
                  </Badge>
                ) : undefined,
              actions: <SettingsRowActions subject={name} actions={rowActions} />,
            }
            return configure ? (
              <ActivityRow
                key={id}
                {...shared}
                onOpen={() => {
                  if (!pending) configure()
                }}
              />
            ) : (
              <ActivityRow key={id} readOnly {...shared} />
            )
          })}
        </SettingsList>
      )}
      {catalogOpen && (
        <OrganizationAccountProviderCatalog
          group={group}
          availableProviders={availableProviders}
          availableMcpConnectors={availableMcpConnectors}
          pending={pending}
          error={error ? getErrorMessage(error) : undefined}
          onClose={() => setCatalogOpen(false)}
          onAdd={addProvider}
        />
      )}
      {databricksOpen && (
        <DatabricksMcpConnectorModal
          key={organizationId}
          open
          organizationId={organizationId}
          existingServer={group.mcpServers.find(
            (server) => server.managedConnectorId === 'databricks'
          )}
          onOpenChange={setDatabricksOpen}
        />
      )}
      {hexOpen && (
        <HexMcpConnectorModal
          key={organizationId}
          open
          organizationId={organizationId}
          configured={group.mcpServers.some((server) => server.managedConnectorId === 'hex')}
          onOpenChange={setHexOpen}
        />
      )}
      {slackOpen && (
        <SlackManagedUsersModal
          open
          organizationId={organizationId}
          credentialGroupId={group.id}
          bots={[]}
          isLoading={false}
          error={null}
          onOpenChange={setSlackOpen}
          initialRequiredScopes={
            group.options.find((option) => option.provider === 'slack')?.requiredScopes
          }
        />
      )}
      {reapplyOpen && (
        <ChipConfirmModal
          open
          onOpenChange={(open) => {
            if (!open) setReapplyOpen(false)
          }}
          title='Re-apply app configuration'
          text='This updates every integration. Some accounts may need to reconnect'
          confirm={{
            label: 'Re-apply',
            pendingLabel: 'Re-applying…',
            variant: 'primary',
            onClick: reapplyConfiguration,
          }}
        />
      )}
      {removing && (
        <ChipConfirmModal
          open
          onOpenChange={(open) => {
            if (!open) setRemoving(null)
          }}
          title={`Remove ${removingName}`}
          text='This removes its connected accounts from the organization'
          defaultAction='none'
          confirm={{
            label: 'Remove',
            pendingLabel: 'Removing…',
            onClick: removeProvider,
          }}
        />
      )}
    </SettingsPanel>
  )
}
