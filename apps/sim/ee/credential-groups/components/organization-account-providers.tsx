'use client'

import { useState } from 'react'
import {
  Badge,
  Chip,
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalFooter,
  ChipModalHeader,
  toast,
  writeTextToClipboard,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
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
  credentialGroupProviderSearchParam,
  credentialGroupProviderSearchUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { CredentialGroupProviderTile } from '@/ee/credential-groups/components/credential-group-provider-tile'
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
  void writeTextToClipboard(
    buildCredentialGroupConnectUrl({ publicId, provider: getCredentialGroupProviderId(provider) })
  ).then(
    () =>
      toast.success('Link copied', {
        description: 'Works for organization members and people you’ve asked to connect.',
      }),
    () => toast.error('Could not copy the link')
  )
}

interface OrganizationAccountProvidersProps {
  organizationId: string
  group: NonNullable<OrganizationAccountsSettings['credentialGroup']>
  availableProviders: CredentialGroupProvider[]
  availableMcpConnectors?: readonly ManagedMcpConnectorId[]
  /** People's connections needing a reconnect, keyed by integration row id. */
  needsReconnectCounts?: Readonly<Record<string, number>>
}

export function OrganizationAccountProviders({
  organizationId,
  group,
  availableProviders,
  availableMcpConnectors,
  needsReconnectCounts,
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
  const reapplyConfiguration = () => {
    if (pending) return
    update.mutate(
      { organizationId, groupId: group.id, update: { options } },
      {
        onSuccess: () => {
          setReapplyOpen(false)
          toast.success('App configuration re-applied')
        },
      }
    )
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
  const removeProvider = () => {
    if (!removing || pending) return
    const onSuccess = () => {
      setRemoving(null)
      toast.success('Integration removed')
    }
    if (removing.kind === 'mcp') {
      removeMcp.mutate({ organizationId, connectorId: removing.connectorId }, { onSuccess })
    } else {
      update.mutate(
        {
          organizationId,
          groupId: group.id,
          update: { options: options.filter((option) => option.provider !== removing.provider) },
        },
        { onSuccess }
      )
    }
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

  return (
    <SettingsPanel
      search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search integrations...' }}
    >
      <SettingsSection
        label='Integrations'
        action={
          <div className='flex flex-wrap items-center gap-2'>
            <Chip
              leftAdornment={<Plus className='size-[14px]' />}
              disabled={pending}
              onClick={() => {
                update.reset()
                addMcp.reset()
                removeMcp.reset()
                setCatalogOpen(true)
              }}
            >
              Add integration
            </Chip>
            {options.length > 0 && (
              <RowActionsMenu
                label='Integration actions'
                actions={[
                  {
                    label: 'Re-apply app configuration',
                    disabled: pending,
                    onSelect: () => {
                      update.reset()
                      setReapplyOpen(true)
                    },
                  },
                ]}
              />
            )}
          </div>
        }
      >
        <div className={RESOURCE_LIST_STACK}>
          {visibleRows.map(({ id, name, icon: Icon, configure, copyLink, choice }) => {
            const reconnectCount = needsReconnectCounts?.[id] ?? 0
            return (
              <SettingsResourceRow
                key={id}
                iconVariant='custom'
                icon={
                  <CredentialGroupProviderTile
                    provider={choice.kind === 'oauth' ? choice.provider : choice.connectorId}
                    icon={Icon}
                  />
                }
                title={name}
                badge={
                  reconnectCount > 0 ? (
                    <Badge variant='amber' size='sm' dot>
                      {reconnectCount} {reconnectCount === 1 ? 'needs' : 'need'} reconnect
                    </Badge>
                  ) : undefined
                }
                trailing={
                  <div className='flex items-center gap-2'>
                    {configure && (
                      <Chip disabled={pending} onClick={configure}>
                        Configure
                      </Chip>
                    )}
                    <RowActionsMenu
                      label={`${name} actions`}
                      actions={[
                        ...(copyLink ? [{ label: 'Copy connect link', onSelect: copyLink }] : []),
                        {
                          label: 'Remove',
                          destructive: true,
                          disabled: pending,
                          onSelect: () => {
                            update.reset()
                            addMcp.reset()
                            removeMcp.reset()
                            setRemoving(choice)
                          },
                        },
                      ]}
                    />
                  </div>
                }
              />
            )
          })}
          {!visibleRows.length && (
            <SettingsEmptyState variant='inline'>
              {normalizedSearch
                ? 'No integrations match your search'
                : 'Add an integration to start connecting accounts.'}
            </SettingsEmptyState>
          )}
        </div>
      </SettingsSection>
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
            if (!open && !update.isPending) setReapplyOpen(false)
          }}
          title='Re-apply app configuration'
          text='This updates every integration. Some accounts may need to reconnect.'
          confirm={{
            label: 'Re-apply',
            pendingLabel: 'Re-applying…',
            pending: update.isPending,
            variant: 'primary',
            onClick: reapplyConfiguration,
          }}
        >
          <ChipModalError>{update.error ? getErrorMessage(update.error) : null}</ChipModalError>
        </ChipConfirmModal>
      )}
      {removing && (
        <ChipModal
          open
          size='sm'
          srTitle={`Remove ${removingName}`}
          dismissDisabled={pending}
          onOpenChange={(open) => {
            if (!open && !pending) setRemoving(null)
          }}
        >
          <ChipModalHeader onClose={() => setRemoving(null)} closeDisabled={pending}>
            Remove {removingName}
          </ChipModalHeader>
          <ChipModalBody>
            <p className='px-2 text-[var(--text-body)] text-sm'>
              Remove this integration and its connected accounts from the organization?
            </p>
            <ChipModalError>{error ? getErrorMessage(error) : null}</ChipModalError>
          </ChipModalBody>
          <ChipModalFooter
            defaultAction='none'
            onCancel={() => setRemoving(null)}
            cancelDisabled={pending}
            primaryAction={{
              label: pending ? 'Removing…' : 'Remove',
              variant: 'destructive',
              disabled: pending,
              onClick: removeProvider,
            }}
          />
        </ChipModal>
      )}
    </SettingsPanel>
  )
}
