'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { EmptyState } from '@sim/emcn/empty-state'
import { TextField } from '@sim/emcn/field'
import { AutofillDecoys } from '@sim/emcn/field/autofill-decoys'
import { SecretField } from '@sim/emcn/field/value-fields'
import { StatusTag } from '@sim/emcn/status'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import {
  DetailHeader,
  FieldStack,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import styles from '@/app/(product)/_components/workspace/settings/sections/byok/byok.module.css'
import {
  MODELS_SECTION,
  PROVIDER_SECTIONS,
  PROVIDERS,
} from '@/app/(product)/_components/workspace/settings/sections/byok/providers'
import { type BYOKProviderId, maxByokKeysForProvider } from '@/app/(product)/_lib/data/byok'
import { plural } from '@/app/(product)/_lib/shared/plural'

/** A stored key, in rotation order within its provider. */
export interface ByokManagerKey {
  id: string
  name: string | null
  maskedKey: string
  /** The server an endpoint provider's key points at. */
  baseUrl: string | null
}

/** Independent key-management actions open to the viewer. */
export interface ByokManagerCapabilities {
  add: boolean
  update: boolean
  delete: boolean
}

interface SaveKeyParams {
  providerId: BYOKProviderId
  /** Absent for an endpoint provider saved without a key. */
  apiKey?: string
  baseUrl?: string
  keyId?: string
  name: string
}

/** What both the provider list and one provider's keys need to add, replace and delete keys. */
export interface ByokKeyActions {
  keysByProvider: ReadonlyMap<string, readonly ByokManagerKey[]>
  capabilities: ByokManagerCapabilities
  /** Usage copy that replaces the key dialog's default for a provider. */
  keyUsageDescription?: (providerId: BYOKProviderId) => string
  /** The consequence of deleting a provider's last key. */
  lastKeyDeleteMessage: string
  isDeleting: boolean
  onSaveKey: (params: SaveKeyParams) => Promise<void>
  onDeleteKey: (providerId: BYOKProviderId, keyId: string) => Promise<void>
}

type ByokProvider = (typeof PROVIDERS)[number]

const NO_KEYS: readonly ByokManagerKey[] = []

function providerName(providerId: BYOKProviderId): string {
  return PROVIDERS.find((provider) => provider.id === providerId)?.name ?? 'provider'
}

/** A provider whose entry is a server the workspace runs: a base URL and an optional key. */
function isEndpoint(provider: ByokProvider): boolean {
  return provider.baseUrlPlaceholder !== undefined
}

/** What a stored entry shows: an endpoint's server beside its key. */
function keyDescription(key: ByokManagerKey): string {
  return key.baseUrl ? `${key.baseUrl} · ${key.maskedKey || 'No API key'}` : key.maskedKey
}

interface KeyDialogProps {
  provider: ByokProvider
  /** The key being replaced; absent when adding one. */
  existing?: ByokManagerKey
  description?: string
  onSave: (params: SaveKeyParams) => Promise<void>
  onClose: () => void
}

/** Adds a provider key or replaces one's secret, holding its own draft. */
function KeyDialog({ provider, existing, description, onSave, onClose }: KeyDialogProps) {
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? '')
  const [name, setName] = useState(existing?.name ?? '')
  const endpoint = isEndpoint(provider)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={`${existing ? 'Update' : 'Add'} ${provider.name} ${endpoint ? 'endpoint' : 'API key'}`}
      description={
        description ??
        (endpoint
          ? `${provider.name} requests go to this server; its key is stored encrypted`
          : `Requests round-robin across every ${provider.name} key, stored encrypted`)
      }
      confirmLabel='Save'
      confirmDisabled={endpoint ? !baseUrl.trim() : !apiKey.trim()}
      submitOnEnter
      onConfirm={() =>
        onSave({
          providerId: provider.id,
          apiKey: apiKey.trim() || undefined,
          baseUrl: endpoint ? baseUrl.trim() : undefined,
          keyId: existing?.id,
          name: name.trim(),
        })
      }
    >
      <AutofillDecoys />
      <FieldStack>
        {provider.baseUrlPlaceholder !== undefined && (
          <TextField
            label='Base URL'
            required
            placeholder={provider.baseUrlPlaceholder}
            value={baseUrl}
            onChange={setBaseUrl}
          />
        )}
        <SecretField
          label='API key'
          required={!endpoint}
          optional={endpoint}
          name='byok_api_key'
          placeholder={
            endpoint && existing ? 'Leave blank to keep the current key' : provider.placeholder
          }
          value={apiKey}
          onChange={setApiKey}
        />
        <TextField
          label='Name'
          optional
          placeholder='e.g. Production key'
          maxLength={120}
          value={name}
          onChange={setName}
        />
      </FieldStack>
    </Dialog>
  )
}

interface DeleteTarget {
  providerId: BYOKProviderId
  keyId: string
}

/** The add or update dialog and the delete confirm, opened from a provider row or its keys. */
function useKeyDialogs({
  keysByProvider,
  capabilities,
  keyUsageDescription,
  lastKeyDeleteMessage,
  isDeleting,
  onSaveKey,
  onDeleteKey,
}: ByokKeyActions) {
  const [editing, setEditing] = useState<{
    provider: ByokProvider
    key?: ByokManagerKey
  } | null>(null)
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null)
  const providerKeys = (providerId: string) => keysByProvider.get(providerId) ?? NO_KEYS

  const dialogs = (
    <>
      {editing && (
        <KeyDialog
          provider={editing.provider}
          existing={editing.key}
          description={keyUsageDescription?.(editing.provider.id)}
          onSave={onSaveKey}
          onClose={() => setEditing(null)}
        />
      )}
      <AlertDialog
        target={deleting}
        onClose={() => setDeleting(null)}
        title={(target) => `Delete ${providerName(target.providerId)} key`}
        description={(target) => {
          const consequence =
            providerKeys(target.providerId).length === 1
              ? lastKeyDeleteMessage
              : `Requests will continue using the remaining ${providerName(target.providerId)} keys.`
          return `${consequence} This action cannot be undone.`
        }}
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        confirmDisabled={!capabilities.delete}
        pending={isDeleting}
        onConfirm={(target) => onDeleteKey(target.providerId, target.keyId)}
      />
    </>
  )

  return {
    providerKeys,
    edit: (provider: ByokProvider, key?: ByokManagerKey) => setEditing({ provider, key }),
    remove: setDeleting,
    dialogs,
  }
}

interface ByokProviderListProps {
  actions: ByokKeyActions
  /** Whether the viewer's permission group allows a provider; a withheld one with keys stays listed. */
  isProviderAllowed: (providerId: BYOKProviderId) => boolean
  /** Providers whose key this workspace inherits from its organization. */
  inheritedProviderIds: ReadonlySet<BYOKProviderId>
  searchTerm: string
  onOpenProvider: (providerId: BYOKProviderId) => void
  /** Where to ask for a model provider the group withholds, when an admin takes such requests. */
  requestAccessHref?: string
}

/**
 * Providers grouped by kind. A provider with no key adds one in place; one with keys opens its
 * pool as a sub-view.
 */
export function ByokProviderList({
  isProviderAllowed,
  inheritedProviderIds,
  searchTerm,
  onOpenProvider,
  actions,
  requestAccessHref,
}: ByokProviderListProps) {
  const { capabilities } = actions
  const { providerKeys, edit, dialogs } = useKeyDialogs(actions)
  const canManageKeys = capabilities.add || capabilities.update || capabilities.delete

  const term = searchTerm.trim().toLowerCase()
  const visibleSections = PROVIDER_SECTIONS.map((section) => ({
    label: section.label,
    rows: PROVIDERS.filter(
      (provider) =>
        section.ids.includes(provider.id) &&
        (isProviderAllowed(provider.id) || providerKeys(provider.id).length > 0) &&
        (!term ||
          provider.name.toLowerCase().includes(term) ||
          provider.description.toLowerCase().includes(term))
    ),
  }))
    // Without a search, the Models section stays while it ends in a way to request a withheld one.
    .filter(
      (section) =>
        section.rows.length > 0 ||
        (!term && section.label === MODELS_SECTION && requestAccessHref)
    )

  return (
    <>
      {visibleSections.length === 0 ? (
        <EmptyState title='No matching providers' />
      ) : (
        visibleSections.map((section) => (
          <SettingsSection key={section.label} title={section.label}>
            {section.rows.map((provider) => {
              const keys = providerKeys(provider.id)
              const inherited = inheritedProviderIds.has(provider.id)
              return (
                <SettingsRow
                  key={provider.id}
                  label={provider.name}
                  description={provider.description}
                  leading={<BrandMark providerId={provider.id} icon={provider.icon} />}
                >
                  {(inherited || keys.length > 0 || capabilities.add) && (
                    <>
                      {inherited && <StatusTag label='Inherited from organization' />}
                      {keys.length === 0 ? (
                        capabilities.add && (
                          <Button size='sm' onClick={() => edit(provider)}>
                            {isEndpoint(provider) ? 'Add endpoint' : 'Add key'}
                          </Button>
                        )
                      ) : (
                        <>
                          <span className={styles.count} data-type='T043'>
                            {plural(keys.length, 'key')}
                          </span>
                          <Button size='sm' onClick={() => onOpenProvider(provider.id)}>
                            {canManageKeys ? 'Manage' : 'View'}
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </SettingsRow>
              )
            })}
            {section.label === MODELS_SECTION && requestAccessHref && (
              <SettingsRow
                label='Need another model provider?'
                description='Ask an admin to allow a provider your group withholds'
              >
                <Button size='sm' href={requestAccessHref}>
                  Request access
                </Button>
              </SettingsRow>
            )}
          </SettingsSection>
        ))
      )}
      {dialogs}
    </>
  )
}

interface ByokProviderKeysProps {
  actions: ByokKeyActions
  providerId: BYOKProviderId
  onBack: () => void
}

/** One provider's pool of keys: replace or delete each, and add one up to the provider's limit. */
export function ByokProviderKeys({ providerId, onBack, actions }: ByokProviderKeysProps) {
  const { capabilities } = actions
  const { providerKeys, edit, remove, dialogs } = useKeyDialogs(actions)
  const provider = PROVIDERS.find((candidate) => candidate.id === providerId)
  if (!provider) return null
  const keys = providerKeys(provider.id)
  const endpoint = isEndpoint(provider)
  const maxKeys = maxByokKeysForProvider(provider.id)
  const addKey = capabilities.add ? (
    <Button
      size='sm'
      iconLeft='I074'
      disabled={keys.length >= maxKeys}
      disabledReason={endpoint ? 'Update the endpoint instead' : 'Key limit reached'}
      onClick={() => edit(provider)}
    >
      {endpoint ? 'Add endpoint' : 'Add key'}
    </Button>
  ) : undefined

  return (
    <SectionStack>
      <DetailHeader
        backLabel='BYOK'
        onBack={onBack}
        title={provider.name}
        description={
          endpoint
            ? 'Requests go to this server; its key is stored encrypted'
            : 'Requests round-robin across these keys, stored encrypted'
        }
      />
      <SettingsList
        title={endpoint ? 'Endpoint' : 'Keys'}
        empty={
          keys.length === 0
            ? { title: endpoint ? 'No endpoint yet' : 'No keys yet', action: addKey }
            : undefined
        }
      >
        {keys.map((key) => (
          <SettingsRow
            key={key.id}
            label={key.name ?? (endpoint ? 'Unnamed endpoint' : 'Unnamed key')}
            description={keyDescription(key)}
          >
            {(capabilities.update || capabilities.delete) && (
              <>
                {capabilities.update && (
                  <Button size='sm' onClick={() => edit(provider, key)}>
                    Update
                  </Button>
                )}
                {capabilities.delete && (
                  <Button
                    variant='destructive'
                    size='sm'
                    onClick={() => remove({ providerId: provider.id, keyId: key.id })}
                  >
                    Delete
                  </Button>
                )}
              </>
            )}
          </SettingsRow>
        ))}
        {addKey && (
          <SettingsRow
            label={endpoint ? 'New endpoint' : 'New key'}
            description={
              endpoint
                ? 'One endpoint for this provider'
                : `Up to ${plural(maxKeys, 'key')} per provider`
            }
          >
            {addKey}
          </SettingsRow>
        )}
      </SettingsList>
      {dialogs}
    </SectionStack>
  )
}
