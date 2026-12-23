'use client'

import { type ReactNode, useMemo, useState } from 'react'
import {
  ActivityRow,
  Button,
  ChipConfirmModal,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  EmptyLine,
} from '@sim/emcn'
import { Eye, EyeOff, Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { BYOKProviderKeysModal } from '@/app/workspace/[workspaceId]/settings/components/byok/byok-provider-keys-modal'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'

const logger = createLogger('BYOKKeyManager')

export interface BYOKManagerProvider {
  id: string
  name: string
  icon: React.ComponentType<{ className?: string }>
  /** A use of the key that isn't obvious from the provider, such as embeddings. */
  description?: string
  /** The key's prefix or kind, only when the provider has one (`sk-…`). */
  placeholder?: string
  /**
   * Set for a provider whose entry is a server the workspace runs: the modal then asks for a
   * required base URL (with this placeholder) and makes the API key optional.
   */
  baseUrlPlaceholder?: string
  /** Optional decorative status shown beside the provider row. */
  badge?: ReactNode
}

/** A stored key as rendered by the manager. */
export interface BYOKManagerKey {
  id: string
  name: string | null
  /** Empty when an endpoint entry stores no key. */
  maskedKey: string
  /** The server an endpoint provider's entry points at; null for every other provider. */
  baseUrl: string | null
}

/**
 * Optional provider grouping. Each provider id should belong to exactly one
 * section; rows keep their {@link BYOKKeyManagerBaseProps.providers} order
 * within a group. When omitted, providers render as a single flat list.
 */
export interface BYOKProviderSection {
  label: string
  ids: string[]
  /** Shown under the section's rows, and hidden while searching. */
  footer?: ReactNode
}

/** Independent key-management actions available to the current viewer. */
export interface BYOKManagerCapabilities {
  add: boolean
  update: boolean
  delete: boolean
  /** Why changes are paused (the connection is down): the commands stay, disabled with it. */
  pausedReason?: string
}

interface BYOKKeyManagerProps {
  /** Providers to render, in display order. */
  providers: BYOKManagerProvider[]
  isLoading: boolean
  isSaving?: boolean
  capabilities?: BYOKManagerCapabilities
  /** Labeled provider groups. When omitted, renders a single flat list. */
  sections?: BYOKProviderSection[]
  /** Optional security copy shown in the add/update modal. */
  keyUsageDescription?: string | ((providerId: string) => string | undefined)
  /** Consequence shown when deleting a provider's last stored key. */
  lastKeyDeleteMessage?: string
  /** The page's provider search, applied to the rows. */
  searchTerm: string
  /** Stored keys grouped by provider id, in rotation order. */
  keysByProvider: ReadonlyMap<string, BYOKManagerKey[]>
  /** Maximum keys allowed per provider. */
  maxKeysForProvider: (providerId: string) => number
  /**
   * Persist a key. `keyId` updates that key in place; otherwise a new key is
   * added. Throw to surface an error in the modal.
   */
  onSaveKey: (params: {
    providerId: string
    /** Absent when an endpoint provider's entry is saved without a key. */
    apiKey?: string
    /** Set only for an endpoint provider. */
    baseUrl?: string
    keyId?: string
    name: string
  }) => Promise<void>
  /** Remove a single key. */
  onDeleteKey: (providerId: string, keyId: string) => Promise<void>
}

interface EditingState {
  providerId: string
  /** Set when updating an existing key. */
  keyId?: string
}

interface DeleteConfirmState {
  providerId: string
  keyId: string
  /** What the confirm names the key: its own name, else its provider's. */
  label: string
}

const NO_KEYS: BYOKManagerKey[] = []
const DEFAULT_CAPABILITIES: BYOKManagerCapabilities = {
  add: true,
  update: true,
  delete: true,
}

/**
 * The BYOK provider list with its add, update and delete dialogs. Each provider holds a pool of
 * keys that requests round-robin across. Renders content only; the caller owns the page chrome.
 */
export function BYOKKeyManager({
  providers,
  isLoading,
  isSaving = false,
  capabilities = DEFAULT_CAPABILITIES,
  sections,
  keyUsageDescription,
  lastKeyDeleteMessage = "This workspace goes back to using Sim's keys.",
  searchTerm,
  keysByProvider,
  maxKeysForProvider,
  onSaveKey,
  onDeleteKey,
}: BYOKKeyManagerProps) {
  const [editing, setEditing] = useState<EditingState | null>(null)
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [baseUrlInput, setBaseUrlInput] = useState('')
  const [nameInput, setNameInput] = useState('')
  const [showApiKey, setShowApiKey] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(null)
  const [managingProviderId, setManagingProviderId] = useState<string | null>(null)

  const filteredProviders = useMemo(() => {
    if (!searchTerm.trim()) return providers
    const searchLower = searchTerm.toLowerCase()
    return providers.filter(
      (p) =>
        p.name.toLowerCase().includes(searchLower) ||
        p.description?.toLowerCase().includes(searchLower)
    )
  }, [searchTerm, providers])

  const filteredIds = useMemo(
    () => new Set(filteredProviders.map((p) => p.id)),
    [filteredProviders]
  )

  const getProviderKeys = (providerId: string): BYOKManagerKey[] =>
    keysByProvider.get(providerId) ?? NO_KEYS

  const showNoResults = searchTerm.trim() !== '' && filteredProviders.length === 0
  const editingMeta = providers.find((p) => p.id === editing?.providerId)
  const resolvedKeyUsageDescription =
    typeof keyUsageDescription === 'function'
      ? keyUsageDescription(editing?.providerId ?? '')
      : keyUsageDescription
  const deleteMeta = providers.find((p) => p.id === deleteConfirm?.providerId)
  const managingMeta = providers.find((p) => p.id === managingProviderId) ?? null
  const isUpdatingExistingKey = !!editing?.keyId
  const canSaveEditingKey =
    (isUpdatingExistingKey ? capabilities.update : capabilities.add) && !capabilities.pausedReason
  const editingEndpoint = editingMeta?.baseUrlPlaceholder !== undefined
  const hasRequiredInput = editingEndpoint ? !!baseUrlInput.trim() : !!apiKeyInput.trim()
  const isDeletingLastKey =
    !!deleteConfirm && getProviderKeys(deleteConfirm.providerId).length === 1

  const openEditModal = (providerId: string, key?: BYOKManagerKey) => {
    if (key ? !capabilities.update : !capabilities.add) return

    setManagingProviderId(null)
    setEditing({ providerId, keyId: key?.id })
    setApiKeyInput('')
    setBaseUrlInput(key?.baseUrl ?? '')
    setNameInput(key?.name ?? '')
    setShowApiKey(false)
    setError(null)
  }

  const closeEditModal = () => {
    setEditing(null)
    setApiKeyInput('')
    setBaseUrlInput('')
    setNameInput('')
    setShowApiKey(false)
    setError(null)
  }

  const openDeleteConfirm = (providerId: string, key: BYOKManagerKey) => {
    if (!capabilities.delete) return

    const providerName = providers.find((p) => p.id === providerId)?.name ?? 'Provider'
    setManagingProviderId(null)
    setDeleteConfirm({ providerId, keyId: key.id, label: key.name || `${providerName} key` })
  }

  const handleSave = async () => {
    if (!editing || !hasRequiredInput || isSaving || !canSaveEditingKey) {
      return
    }

    setError(null)
    try {
      await onSaveKey({
        providerId: editing.providerId,
        apiKey: apiKeyInput.trim() || undefined,
        baseUrl: editingEndpoint ? baseUrlInput.trim() : undefined,
        keyId: editing.keyId,
        name: nameInput.trim(),
      })
      closeEditModal()
    } catch (err) {
      setError(getUserFacingErrorMessage(err, "Couldn't save API key. Try again."))
      logger.error('Failed to save BYOK key', { error: err })
    }
  }

  const handleDelete = async () => {
    if (!deleteConfirm || !capabilities.delete) return
    await onDeleteKey(deleteConfirm.providerId, deleteConfirm.keyId)
  }

  const renderMetadata = (provider: BYOKManagerProvider) => {
    const keyCount = getProviderKeys(provider.id).length
    if (keyCount === 0) return provider.badge
    return (
      <>
        {provider.badge}
        <span className='whitespace-nowrap'>
          {keyCount} {keyCount === 1 ? 'key' : 'keys'}
        </span>
      </>
    )
  }

  const renderRow = (provider: BYOKManagerProvider) => {
    const Icon = provider.icon

    const shared = {
      leading: <Icon />,
      title: provider.name,
      detail: provider.description,
      textMetadata: renderMetadata(provider),
    }
    if (getProviderKeys(provider.id).length > 0) {
      return (
        <ActivityRow
          key={provider.id}
          {...shared}
          onOpen={() => setManagingProviderId(provider.id)}
        />
      )
    }
    return (
      <ActivityRow
        key={provider.id}
        readOnly
        {...shared}
        actions={
          capabilities.add ? (
            <SettingsRowActions
              subject={provider.name}
              actions={[
                {
                  label: 'Add key',
                  icon: Plus,
                  primary: true,
                  disabled: Boolean(capabilities.pausedReason),
                  disabledReason: capabilities.pausedReason,
                  onSelect: () => openEditModal(provider.id),
                },
              ]}
            />
          ) : undefined
        }
      />
    )
  }

  return (
    <>
      {isLoading ? null : showNoResults ? (
        <EmptyLine>No matching providers</EmptyLine>
      ) : sections ? (
        sections.map((section) => {
          const rows = providers.filter((p) => section.ids.includes(p.id) && filteredIds.has(p.id))
          const footer = searchTerm.trim() ? undefined : section.footer
          if (rows.length === 0 && !footer) return null

          return (
            <div key={section.label} className='flex flex-col gap-2'>
              <SettingsList title={section.label} empty='No providers'>
                {rows.map(renderRow)}
              </SettingsList>
              {footer}
            </div>
          )
        })
      ) : (
        <SettingsList title='Providers' empty='No providers'>
          {filteredProviders.map(renderRow)}
        </SettingsList>
      )}

      <BYOKProviderKeysModal
        open={!!managingProviderId}
        onOpenChange={(open) => {
          if (!open) setManagingProviderId(null)
        }}
        provider={managingMeta}
        keys={managingProviderId ? getProviderKeys(managingProviderId) : NO_KEYS}
        maxKeys={managingProviderId ? maxKeysForProvider(managingProviderId) : 0}
        capabilities={capabilities}
        onAddKey={() => managingProviderId && openEditModal(managingProviderId)}
        onUpdateKey={(key) => managingProviderId && openEditModal(managingProviderId, key)}
        onDeleteKey={(key) => managingProviderId && openDeleteConfirm(managingProviderId, key)}
      />

      <ChipModal
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) closeEditModal()
        }}
        srTitle='Add or edit API key'
      >
        <ChipModalHeader onClose={closeEditModal}>
          {editingMeta && (
            <>
              {isUpdatingExistingKey ? 'Edit' : 'Add'} {editingMeta.name}{' '}
              {editingEndpoint ? 'endpoint' : 'API key'}
            </>
          )}
        </ChipModalHeader>
        <ChipModalBody>
          {resolvedKeyUsageDescription && (
            <ChipModalDescription>{resolvedKeyUsageDescription}</ChipModalDescription>
          )}
          {editingEndpoint && (
            <ChipModalField
              type='input'
              title='Base URL'
              value={baseUrlInput}
              onChange={(value) => {
                setBaseUrlInput(value)
                if (error) setError(null)
              }}
              placeholder={editingMeta?.baseUrlPlaceholder}
              inputType='url'
              autoComplete='off'
              maxLength={2048}
              required
            />
          )}
          <ChipModalField type='custom' title='API key' required={!editingEndpoint}>
            <input
              type='text'
              name='fakeusernameremembered'
              autoComplete='username'
              aria-hidden='true'
              style={{
                position: 'absolute',
                left: '-9999px',
                opacity: 0,
                pointerEvents: 'none',
              }}
              tabIndex={-1}
              readOnly
            />
            <ChipInput
              aria-label='API key'
              type={showApiKey ? 'text' : 'password'}
              value={apiKeyInput}
              onChange={(e) => {
                setApiKeyInput(e.target.value)
                if (error) setError(null)
              }}
              placeholder={
                editingEndpoint && isUpdatingExistingKey
                  ? 'Leave blank to keep the current key'
                  : editingMeta?.placeholder
              }
              name='byok_api_key'
              autoComplete='off'
              autoCorrect='off'
              autoCapitalize='off'
              data-lpignore='true'
              data-form-type='other'
              endAdornment={
                <Button
                  variant='quiet'
                  size='icon-sm'
                  className='shrink-0'
                  onClick={() => setShowApiKey(!showApiKey)}
                  aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                >
                  {showApiKey ? <EyeOff className='size-3.5' /> : <Eye className='size-3.5' />}
                </Button>
              }
            />
          </ChipModalField>
          <ChipModalField
            type='input'
            title='Name'
            value={nameInput}
            onChange={setNameInput}
            maxLength={120}
          />
          <ChipModalError>{error}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={closeEditModal}
          cancelDisabled={isSaving}
          primaryAction={{
            label: isSaving ? 'Saving…' : 'Save',
            onClick: () => void handleSave(),
            disabled: !hasRequiredInput || isSaving || !canSaveEditingKey,
          }}
        />
      </ChipModal>

      <ChipConfirmModal
        open={!!deleteConfirm}
        onOpenChange={(open) => {
          if (!open) setDeleteConfirm(null)
        }}
        title='Delete API key'
        text={[
          { text: deleteConfirm?.label ?? '', bold: true },
          ' is deleted. ',
          isDeletingLastKey
            ? lastKeyDeleteMessage
            : `Requests continue using the remaining ${deleteMeta?.name ?? 'provider'} keys.`,
          ' This cannot be undone',
        ]}
        confirm={{
          label: 'Delete',
          onClick: handleDelete,
          disabled: !capabilities.delete || Boolean(capabilities.pausedReason),
          pendingLabel: 'Deleting…',
        }}
      />
    </>
  )
}
