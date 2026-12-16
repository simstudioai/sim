'use client'

import { useState } from 'react'
import {
  ChipButtonGroup,
  ChipButtonGroupItem,
  ChipCombobox,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isApiClientError } from '@/lib/api/client/errors'
import type { ApiKeyAccessLevel, ApiKeyScopes } from '@/lib/api/contracts/api-keys'
import { ApiKeyCreatedModal } from '@/app/workspace/[workspaceId]/settings/components/api-keys/components/api-key-created-modal'
import {
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  type ExpiryOption,
  expiresAtFor,
  type KeyPurpose,
  keyPurposes,
  scopesForPurposes,
} from '@/app/workspace/[workspaceId]/settings/components/api-keys/utils'
import { type CreatedApiKey, useCreateApiKey } from '@/hooks/queries/api-keys'

const logger = createLogger('CreateApiKeyModal')

interface CreateApiKeyModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId?: string
  existingKeyNames?: string[]
  allowPersonalApiKeys?: boolean
  /** The scopes a personal key may hold; the form offers no others. */
  personalScopes?: ApiKeyScopes
  canManageWorkspaceKeys?: boolean
  defaultKeyType?: 'personal' | 'workspace'
  source?: 'settings' | 'deploy_modal'
  /** For a key created to run workflows: hides the access choice and always issues full access. */
  fullAccessOnly?: boolean
  onKeyCreated?: (key: CreatedApiKey) => void
}

const EMPTY_KEY_NAMES: string[] = []
const GENERAL_SCOPES: ApiKeyScopes = ['api:read', 'api:write']

/**
 * Reusable modal for creating API keys.
 * Used in both the API keys settings page and the deploy modal.
 */
export function CreateApiKeyModal({
  open,
  onOpenChange,
  workspaceId,
  existingKeyNames = EMPTY_KEY_NAMES,
  allowPersonalApiKeys = true,
  personalScopes = GENERAL_SCOPES,
  canManageWorkspaceKeys = false,
  defaultKeyType = 'personal',
  source = 'settings',
  fullAccessOnly = false,
  onKeyCreated,
}: CreateApiKeyModalProps) {
  const [keyName, setKeyName] = useState('')
  const [keyType, setKeyType] = useState<'personal' | 'workspace'>(defaultKeyType)
  const offeredPurposes = keyPurposes(personalScopes)
  const defaultPurposes: KeyPurpose[] = offeredPurposes.some(({ value }) => value === 'general')
    ? ['general']
    : []
  const [purposes, setPurposes] = useState<KeyPurpose[]>(defaultPurposes)
  const [access, setAccess] = useState<ApiKeyAccessLevel>('write')
  const [expiry, setExpiry] = useState<ExpiryOption>(DEFAULT_EXPIRY)
  const [createError, setCreateError] = useState<string | null>(null)
  const [newKeySecret, setNewKeySecret] = useState<string | null>(null)
  const createApiKeyMutation = useCreateApiKey()
  /** Only the General API has an access level, and most people have no other scope to choose. */
  const canChoosePurposes =
    keyType === 'personal' && offeredPurposes.some(({ value }) => value !== 'general')
  const canChooseAccess =
    !fullAccessOnly && (keyType === 'workspace' || purposes.includes('general'))

  /**
   * The form is seeded when the modal OPENS, not when this component mounts.
   *
   * It mounts with its host page, and on the settings page `defaultKeyType` is
   * computed from a permission-group policy that is still loading at that
   * moment — so it starts as the fail-closed `'workspace'` and only becomes
   * `'personal'` once the query answers. Seeding once at mount left a non-admin
   * holding `'workspace'`, which they may not create, with no type selector
   * rendered to change it and Create permanently disabled.
   *
   * Adjusting during render off the previous `open` rather than in an effect:
   * there is no external system to synchronize with, only a prop transition.
   */
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setKeyName('')
      setKeyType(defaultKeyType)
      setPurposes(defaultPurposes)
      setAccess('write')
      setExpiry(DEFAULT_EXPIRY)
      setCreateError(null)
    }
  }

  const canCreateKeyType =
    keyType === 'personal'
      ? allowPersonalApiKeys && purposes.length > 0
      : canManageWorkspaceKeys && Boolean(workspaceId)

  const handleCreateKey = async () => {
    const trimmedName = keyName.trim()
    if (!trimmedName || !canCreateKeyType || createApiKeyMutation.isPending) return

    const isDuplicate = existingKeyNames.some(
      (name) => name.toLowerCase() === trimmedName.toLowerCase()
    )
    if (isDuplicate) {
      setCreateError(
        keyType === 'workspace'
          ? `A workspace API key named "${trimmedName}" already exists. Please choose a different name.`
          : `A personal API key named "${trimmedName}" already exists. Please choose a different name.`
      )
      return
    }

    setCreateError(null)
    try {
      if (keyType === 'workspace' && !workspaceId) return
      const settings = { name: trimmedName, expiresAt: expiresAtFor(expiry) }
      const chosenAccess = canChooseAccess ? access : 'write'
      const data = await createApiKeyMutation.mutateAsync(
        keyType === 'workspace' && workspaceId
          ? { ...settings, source, access: chosenAccess, workspaceId, keyType }
          : {
              ...settings,
              keyType: 'personal',
              access: purposes.includes('general') ? chosenAccess : 'none',
              scopes: scopesForPurposes(purposes, chosenAccess),
            }
      )

      setNewKeySecret(data.key.key)
      onOpenChange(false)
      onKeyCreated?.(data.key)
    } catch (error: unknown) {
      logger.error('API key creation failed:', { error })
      const errorMessage = getErrorMessage(error, 'Failed to create API key. Please try again.')
      if (isApiClientError(error) && (error.status === 403 || error.status === 409)) {
        setCreateError(errorMessage)
      } else {
        setCreateError('Failed to create API key. Please check your connection and try again.')
      }
    }
  }

  const handleClose = () => {
    if (!createApiKeyMutation.isPending) onOpenChange(false)
  }

  return (
    <>
      <ChipModal
        open={open}
        onOpenChange={(nextOpen) => {
          if (!createApiKeyMutation.isPending) onOpenChange(nextOpen)
        }}
        dismissDisabled={createApiKeyMutation.isPending}
        srTitle='Create new API key'
      >
        <ChipModalHeader onClose={handleClose}>Create new API key</ChipModalHeader>
        <ChipModalBody>
          {canManageWorkspaceKeys && (
            <ChipModalField type='custom' title='Key type'>
              <ChipButtonGroup
                value={keyType}
                onValueChange={(value) => {
                  setKeyType(value as 'personal' | 'workspace')
                  if (createError) setCreateError(null)
                }}
              >
                <ChipButtonGroupItem value='personal' disabled={!allowPersonalApiKeys}>
                  Personal
                </ChipButtonGroupItem>
                <ChipButtonGroupItem value='workspace'>Workspace</ChipButtonGroupItem>
              </ChipButtonGroup>
            </ChipModalField>
          )}
          <ChipModalField
            type='input'
            title='Name'
            value={keyName}
            onChange={(value) => {
              setKeyName(value)
              if (createError) setCreateError(null)
            }}
            placeholder='e.g., Development, Production'
            autoComplete='off'
            required
          />
          {canChoosePurposes && (
            <ChipModalField type='custom' title='Scopes' required submitOnEnter={false}>
              {(aria) => (
                <ChipCombobox
                  {...aria}
                  aria-label='Scopes'
                  multiSelect
                  options={offeredPurposes}
                  multiSelectValues={purposes}
                  onMultiSelectChange={(next) => setPurposes(next as KeyPurpose[])}
                  placeholder='Choose what this key can do'
                />
              )}
            </ChipModalField>
          )}
          {canChooseAccess && (
            <ChipModalField
              type='custom'
              title={canChoosePurposes ? 'General API access' : 'Access'}
            >
              <ChipButtonGroup
                value={access}
                onValueChange={(value) => setAccess(value as ApiKeyAccessLevel)}
              >
                <ChipButtonGroupItem value='write'>Full access</ChipButtonGroupItem>
                <ChipButtonGroupItem value='read'>Read only</ChipButtonGroupItem>
              </ChipButtonGroup>
            </ChipModalField>
          )}
          <ChipModalField
            type='dropdown'
            title='Expires'
            value={expiry}
            onChange={(value) => setExpiry(value as ExpiryOption)}
            options={EXPIRY_OPTIONS}
            align='start'
          />
          {/* Hidden decoy fields to prevent browser autofill */}
          <input
            type='text'
            name='fakeusernameremembered'
            autoComplete='username'
            aria-hidden='true'
            className='-left-[9999px] pointer-events-none absolute opacity-0'
            tabIndex={-1}
            readOnly
          />
          <ChipModalError>{createError}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={handleClose}
          primaryAction={{
            label: createApiKeyMutation.isPending ? 'Creating...' : 'Create',
            onClick: handleCreateKey,
            disabled: !keyName.trim() || createApiKeyMutation.isPending || !canCreateKeyType,
          }}
        />
      </ChipModal>

      <ApiKeyCreatedModal secret={newKeySecret} onClose={() => setNewKeySecret(null)} />
    </>
  )
}
