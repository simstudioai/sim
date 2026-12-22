'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { parseAsString, useQueryState } from 'nuqs'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import { FieldStack, SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import {
  type CredentialGroupActions,
  type DatabricksDraft,
  HEX_SETUP_DEFAULT_HOST,
} from '@/app/(product)/_lib/data/credential-group-actions'
import {
  type CredentialGroupsData,
  type CredentialProvider,
  credentialProviderIconId,
  type DatabricksConfiguration,
} from '@/app/(product)/_lib/data/models/connected-accounts'
import { copyLink } from '@/app/(product)/_lib/shared/row-links'

/**
 * Who an integration's stable connect link works for. It carries no secret: whoever opens it signs
 * in and reaches only their own enrollment.
 */
const CONNECT_LINK_NOTE = 'Works for organization members and people you’ve asked to connect'

/** Providers added and changed through their own setup dialog. */
const CONFIGURABLE_PROVIDERS = new Set(['slack', 'databricks', 'hex'])

interface GroupProvidersProps {
  data: CredentialGroupsData
  actions: CredentialGroupActions
  /** The Slack setup dialog for the chosen provider: live member access, or the fixture's example. */
  renderSlackSetup: (provider: CredentialProvider, onClose: () => void) => ReactNode
}

interface DatabricksFormProps {
  configuration?: DatabricksConfiguration
  onSave: (value: DatabricksDraft) => Promise<void>
  onClose: () => void
}

function DatabricksForm({ configuration, onSave, onClose }: DatabricksFormProps) {
  const [name, setName] = useState(configuration?.name ?? 'Databricks')
  const [url, setUrl] = useState(configuration?.url ?? '')
  const [clientId, setClientId] = useState(configuration?.clientId ?? '')
  const [secret, setSecret] = useState('')
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={configuration ? 'Configure Databricks' : 'Add Databricks'}
      leading={<Icon providerId='databricks' />}
      confirmLabel={configuration ? 'Save' : 'Add'}
      confirmDisabled={!name.trim() || !url.trim() || !clientId.trim()}
      onConfirm={() => {
        const parsed = URL.parse(url)
        if (parsed?.protocol !== 'https:')
          throw new Error('Enter an HTTPS URL for the Databricks server.')
        return onSave({
          name: name.trim(),
          url: parsed.href,
          clientId: clientId.trim(),
          clientSecret: secret,
        })
      }}
    >
      <FieldStack>
        <TextField
          placeholder='Name'
          label='Name'
          maxLength={100}
          required
          value={name}
          onChange={setName}
        />
        <TextField
          label='MCP URL'
          maxLength={2048}
          required
          placeholder='https://workspace.cloud.databricks.com/api/2.0/mcp/…'
          value={url}
          onChange={setUrl}
        />
        <TextField
          placeholder='Enter the OAuth client ID'
          label='OAuth client ID'
          maxLength={512}
          autoComplete='off'
          required
          value={clientId}
          onChange={setClientId}
        />
        <SecretField
          label='OAuth client secret'
          optional
          value={secret}
          autoComplete='new-password'
          placeholder={
            configuration?.hasSecret ? 'Leave blank to keep the current secret' : 'Optional'
          }
          onChange={setSecret}
        />
      </FieldStack>
    </Dialog>
  )
}

interface HexFormProps {
  /** Hex is already added, so saving moves it to another host. */
  configured: boolean
  /** The saved host, once it loads. */
  host?: string
  onSave: (host: string) => Promise<void>
  onClose: () => void
}

/** Adds Hex, or moves it to another workspace host, such as eu.hex.tech. */
function HexForm({ configured, host: savedHost, onSave, onClose }: HexFormProps) {
  const [host, setHost] = useState<string | null>(null)
  const loading = configured && savedHost === undefined
  const value = host ?? savedHost ?? (configured ? '' : HEX_SETUP_DEFAULT_HOST)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={configured ? 'Configure Hex' : 'Add Hex'}
      leading={<Icon providerId='hex' />}
      description={
        configured ? 'People reconnect their Hex accounts after the host changes' : undefined
      }
      confirmLabel={configured ? 'Save' : 'Add'}
      confirmDisabled={loading || !value.trim() || value.trim() === savedHost}
      onConfirm={() => onSave(value.trim())}
    >
      <TextField
        label='Workspace host'
        maxLength={2048}
        required
        disabled={loading}
        placeholder={HEX_SETUP_DEFAULT_HOST}
        value={value}
        onChange={setHost}
      />
    </Dialog>
  )
}

export function GroupProviders({ data, actions, renderSlackSetup }: GroupProvidersProps) {
  const [search, setSearch] = useQueryState(
    'credential-group-provider',
    parseAsString.withDefault('')
  )
  const [catalog, setCatalog] = useState(false)
  const [choice, setChoice] = useState<string | null>(null)
  const [configuration, setConfiguration] = useState<CredentialProvider>()
  const [removing, setRemoving] = useState<CredentialProvider>()
  const [reapplying, setReapplying] = useState(false)
  const configured = data.catalog.filter((item) => data.configured.includes(item.key))
  const available = data.catalog.filter((item) => !data.configured.includes(item.key))
  const visible = configured.filter((item) =>
    item.name.toLowerCase().includes(search.trim().toLowerCase())
  )
  async function add(item: CredentialProvider) {
    if (!data.configured.includes(item.key)) await actions.addProvider(item)
  }
  function choose() {
    const item = available.find((entry) => entry.key === choice)
    if (!item) return
    if (CONFIGURABLE_PROVIDERS.has(item.provider)) setConfiguration(item)
    else return add(item)
  }
  const searching = search.trim().length > 0
  return (
    <SectionStack>
      <SettingsHeaderActions>
        <Button
          iconLeft='I074'
          disabled={!available.length}
          disabledReason='Every available integration is already added'
          onClick={() => {
            setChoice(null)
            setCatalog(true)
          }}
        >
          Add integration
        </Button>
      </SettingsHeaderActions>
      {configured.length > 0 && (
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search integrations'
              placeholder='Search integrations…'
              value={search}
              onValueChange={(value) => void setSearch(value)}
            />
          }
        />
      )}
      <SettingsList
        title='Integrations'
        empty={
          searching && configured.length > 0 ? 'No matching integrations' : 'No integrations yet'
        }
      >
        {visible.map((item) => {
          const connectLink = data.connectLinks?.[item.key]
          const reconnect = data.needsReconnect?.[item.key] ?? 0
          const leading = <Icon providerId={credentialProviderIconId(item)} />
          const textMetadata =
            reconnect > 0
              ? `${reconnect} ${reconnect === 1 ? 'needs' : 'need'} reconnect`
              : undefined
          if (CONFIGURABLE_PROVIDERS.has(item.provider))
            return (
              <ActivityRow
                key={item.key}
                density='comfortable'
                leading={leading}
                title={item.name}
                textMetadata={textMetadata}
                onOpen={() => setConfiguration(item)}
                options={
                  <Menu
                    icon='I108'
                    label='Integration actions'
                    actions={[
                      ...(connectLink
                        ? [
                            {
                              id: 'copy-link',
                              label: 'Copy connect link',
                              icon: 'I006' as const,
                              onSelect: () => void copyLink(connectLink, CONNECT_LINK_NOTE),
                            },
                          ]
                        : []),
                      {
                        id: 'remove',
                        label: 'Remove',
                        icon: 'I105' as const,
                        destructive: true,
                        separatorBefore: Boolean(connectLink),
                        onSelect: () => setRemoving(item),
                      },
                    ]}
                  />
                }
              />
            )
          return (
            <ActivityRow
              key={item.key}
              density='comfortable'
              readOnly
              leading={leading}
              title={item.name}
              textMetadata={textMetadata}
              actions={
                <>
                  {connectLink && (
                    <Button
                      iconLeft='I006'
                      onClick={() => void copyLink(connectLink, CONNECT_LINK_NOTE)}
                    >
                      Copy connect link
                    </Button>
                  )}
                  <Button iconLeft='I105' variant='destructive' onClick={() => setRemoving(item)}>
                    Remove
                  </Button>
                </>
              }
            />
          )
        })}
      </SettingsList>
      {visible.length > 0 && configured.some((item) => item.method === 'oauth') && (
        <SettingsSection title='OAuth apps'>
          <SettingsRow
            label='App configurations'
            description='Apply this deployment’s current app settings; accounts whose app changed reconnect'
          >
            <Button iconLeft='I065' onClick={() => setReapplying(true)}>
              Update configurations
            </Button>
          </SettingsRow>
        </SettingsSection>
      )}
      <Dialog
        open={catalog}
        onOpenChange={setCatalog}
        title='Add integration'
        confirmLabel='Add integration'
        confirmDisabled={!choice}
        onConfirm={choose}
      >
        <Combobox
          label='Available providers'
          searchLabel='Search providers'
          placeholder='Choose an integration'
          options={available.map((item) => ({ value: item.key, label: item.name }))}
          value={choice}
          onValueChange={setChoice}
        />
      </Dialog>
      {configuration?.provider === 'slack' &&
        renderSlackSetup(configuration, () => setConfiguration(undefined))}
      {configuration?.provider === 'databricks' && (
        <DatabricksForm
          configuration={data.databricks}
          onClose={() => setConfiguration(undefined)}
          onSave={actions.saveDatabricks}
        />
      )}
      {configuration?.provider === 'hex' && (
        <HexForm
          configured={data.configured.includes(configuration.key)}
          host={data.hexHost}
          onClose={() => setConfiguration(undefined)}
          onSave={actions.saveHex}
        />
      )}
      <AlertDialog
        target={reapplying}
        onClose={() => setReapplying(false)}
        title='Update configurations'
        description='Accounts whose app changed need to reconnect'
        confirmLabel='Update'
        pendingLabel='Updating…'
        safe
        onConfirm={() => actions.updateConfigurations()}
      />
      <AlertDialog
        target={removing}
        onClose={() => setRemoving(undefined)}
        title={({ name }) => `Remove ${name}`}
        description='Its connected accounts are removed from the organization'
        confirmLabel='Remove'
        pendingLabel='Removing…'
        onConfirm={(provider) => actions.removeProvider(provider)}
      />
    </SectionStack>
  )
}
