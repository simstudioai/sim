'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { AutofillDecoys } from '@sim/emcn/field/autofill-decoys'
import { SecretField } from '@sim/emcn/field/value-fields'
import { Menu } from '@sim/emcn/menu'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import {
  DetailHeader,
  FieldStack,
  Muted,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import {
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
  /** The viewer may add, update and delete keys. */
  canManage: boolean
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
  onSave: (params: SaveKeyParams) => Promise<void>
  onClose: () => void
}

/** Adds a provider key or replaces one's secret, holding its own draft. */
function KeyDialog({ provider, existing, onSave, onClose }: KeyDialogProps) {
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
      leading={<BrandMark providerId={provider.id} icon={provider.icon} />}
      description={
        endpoint
          ? `${provider.name} requests go to this server; its key is stored encrypted`
          : `Requests round-robin across every ${provider.name} key, stored encrypted`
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
  canManage,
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
        confirmDisabled={!canManage}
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
}: ByokProviderListProps) {
  const { canManage } = actions
  const { providerKeys, edit, dialogs } = useKeyDialogs(actions)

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
  })).filter((section) => section.rows.length > 0)

  return (
    <>
      {visibleSections.length === 0 ? (
        <Muted>No matching providers</Muted>
      ) : (
        visibleSections.map((section) => (
          <SettingsList key={section.label} title={section.label} empty='No providers yet'>
            {section.rows.map((provider) => {
              const keys = providerKeys(provider.id)
              const states = [
                inheritedProviderIds.has(provider.id) && 'Inherited from organization',
                keys.length > 0 && plural(keys.length, 'key'),
              ].filter((state): state is string => Boolean(state))
              const textMetadata = states.length > 0 ? states.join(' · ') : undefined
              return keys.length > 0 ? (
                <ActivityRow
                  key={provider.id}
                  density='comfortable'
                  leading={<BrandMark providerId={provider.id} icon={provider.icon} />}
                  title={provider.name}
                  detail={provider.description}
                  textMetadata={textMetadata}
                  onOpen={() => onOpenProvider(provider.id)}
                />
              ) : (
                <ActivityRow
                  key={provider.id}
                  density='comfortable'
                  readOnly
                  leading={<BrandMark providerId={provider.id} icon={provider.icon} />}
                  title={provider.name}
                  detail={provider.description}
                  textMetadata={textMetadata}
                  actions={
                    canManage ? (
                      <Button iconLeft='I074' onClick={() => edit(provider)}>
                        {isEndpoint(provider) ? 'Add endpoint' : 'Add key'}
                      </Button>
                    ) : undefined
                  }
                />
              )
            })}
          </SettingsList>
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
  const { canManage } = actions
  const { providerKeys, edit, remove, dialogs } = useKeyDialogs(actions)
  const provider = PROVIDERS.find((candidate) => candidate.id === providerId)
  if (!provider) return null
  const keys = providerKeys(provider.id)
  const endpoint = isEndpoint(provider)
  const maxKeys = maxByokKeysForProvider(provider.id)
  const addKey = canManage ? (
    <Button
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
        onBack={onBack}
        title={provider.name}
        description={
          endpoint
            ? 'Requests go to this server; its key is stored encrypted'
            : 'Requests round-robin across these keys, stored encrypted'
        }
      >
        {addKey}
      </DetailHeader>
      <SettingsList
        title={endpoint ? 'Endpoint' : 'Keys'}
        empty={endpoint ? 'No endpoint yet' : 'No keys yet'}
      >
        {keys.map((key) => {
          const title = key.name ?? (endpoint ? 'Unnamed endpoint' : 'Unnamed key')
          return canManage ? (
            <ActivityRow
              key={key.id}
              density='comfortable'
              title={title}
              detail={keyDescription(key)}
              onOpen={() => edit(provider, key)}
              options={
                <Menu
                  label={endpoint ? 'Endpoint actions' : 'Key actions'}
                  icon='I108'
                  actions={[
                    {
                      id: 'delete',
                      label: 'Delete',
                      icon: 'trash',
                      destructive: true,
                      onSelect: () => remove({ providerId: provider.id, keyId: key.id }),
                    },
                  ]}
                />
              }
            />
          ) : (
            <ActivityRow
              key={key.id}
              density='comfortable'
              readOnly
              title={title}
              detail={keyDescription(key)}
            />
          )
        })}
      </SettingsList>
      {dialogs}
    </SectionStack>
  )
}
