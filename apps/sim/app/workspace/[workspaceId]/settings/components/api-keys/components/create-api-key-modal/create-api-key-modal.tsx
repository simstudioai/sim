'use client'

import { useId, useState } from 'react'
import {
  GENERAL_API_SCOPES,
  generalApiAccess,
  generalApiScope,
  isGeneralApiScope,
  type PersonalApiKeyScope,
} from '@sim/db/personal-api-key-scopes'
import { ChipDropdown, ChipModalField, ChipSwitch } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isApiClientError } from '@/lib/api/client/errors'
import type { ApiKeyAccessLevel } from '@/lib/api/contracts/api-keys'
import { keyScopeOptions } from '@/app/workspace/[workspaceId]/settings/components/api-keys/utils'
import {
  CreateKeyModal,
  expiresAtFor,
  type ExpiryOption,
} from '@/app/workspace/[workspaceId]/settings/components/keys'
import { useCreateApiKey } from '@/hooks/queries/api-keys'

const logger = createLogger('CreateApiKeyModal')

interface CreateApiKeyModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId?: string
  existingKeyNames?: string[]
  allowPersonalApiKeys?: boolean
  /** The scopes a personal key may hold; the form offers no others. */
  personalScopes?: readonly PersonalApiKeyScope[]
  canManageWorkspaceKeys?: boolean
  defaultKeyType?: 'personal' | 'workspace'
  source?: 'settings' | 'deploy_modal'
  /** For a key created to run workflows: hides the access choice and always issues full access. */
  fullAccessOnly?: boolean
}

const EMPTY_KEY_NAMES: string[] = []

/**
 * Creates a Sim API key through the shared `CreateKeyModal`, adding the key type, scopes and
 * access level. Used by the API keys settings page, the deploy modal and published MCP servers.
 */
export function CreateApiKeyModal({
  open,
  onOpenChange,
  workspaceId,
  existingKeyNames = EMPTY_KEY_NAMES,
  allowPersonalApiKeys = true,
  personalScopes = GENERAL_API_SCOPES,
  canManageWorkspaceKeys = false,
  defaultKeyType = 'personal',
  source = 'settings',
  fullAccessOnly = false,
}: CreateApiKeyModalProps) {
  const scopesTriggerId = useId()
  const [keyType, setKeyType] = useState<'personal' | 'workspace'>(defaultKeyType)
  const scopeOptions = keyScopeOptions(personalScopes)
  const defaultScopes: PersonalApiKeyScope[] = generalApiAccess(personalScopes) ? ['api:write'] : []
  const [scopes, setScopes] = useState(defaultScopes)
  const [access, setAccess] = useState<ApiKeyAccessLevel>('write')
  const createApiKeyMutation = useCreateApiKey()
  /** Only the General API has an access level, and most people have no other scope to choose. */
  const canChooseScopes =
    keyType === 'personal' && scopeOptions.some(({ value }) => !isGeneralApiScope(value))
  const canChooseAccess =
    !fullAccessOnly && (keyType === 'workspace' || scopes.some(isGeneralApiScope))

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
      setKeyType(defaultKeyType)
      setScopes(defaultScopes)
      setAccess('write')
    }
  }

  const canCreateKeyType =
    keyType === 'personal'
      ? allowPersonalApiKeys && scopes.length > 0
      : canManageWorkspaceKeys && Boolean(workspaceId)

  const validate = (name: string) =>
    existingKeyNames.some((existing) => existing.toLowerCase() === name.toLowerCase())
      ? `A ${keyType} API key named "${name}" already exists`
      : null

  const handleCreate = async ({ name, expiry }: { name: string; expiry: ExpiryOption }) => {
    const settings = { name, expiresAt: expiresAtFor(expiry) }
    const chosenAccess = canChooseAccess ? access : 'write'
    try {
      const data = await createApiKeyMutation.mutateAsync(
        keyType === 'workspace' && workspaceId
          ? { ...settings, source, access: chosenAccess, workspaceId, keyType }
          : {
              ...settings,
              keyType: 'personal',
              access: scopes.some(isGeneralApiScope) ? chosenAccess : 'none',
              scopes: scopes.map((scope) =>
                isGeneralApiScope(scope) ? generalApiScope(chosenAccess) : scope
              ),
            }
      )
      return data.key.key
    } catch (error: unknown) {
      logger.error('API key creation failed:', { error })
      throw new Error(
        isApiClientError(error) && (error.status === 403 || error.status === 409)
          ? getErrorMessage(error, "Couldn't create API key. Try again.")
          : "Couldn't create API key. Check your connection and try again."
      )
    }
  }

  return (
    <CreateKeyModal
      open={open}
      onOpenChange={onOpenChange}
      noun='API key'
      canCreate={canCreateKeyType}
      validate={validate}
      onCreate={handleCreate}
      leading={
        canManageWorkspaceKeys &&
        allowPersonalApiKeys && (
          <ChipModalField type='custom' title='Key type'>
            {(aria) => (
              <ChipSwitch
                {...aria}
                value={keyType}
                onChange={setKeyType}
                options={[
                  { value: 'personal', label: 'Personal' },
                  { value: 'workspace', label: 'Workspace' },
                ]}
              />
            )}
          </ChipModalField>
        )
      }
    >
      {canChooseScopes && (
        <ChipModalField type='custom' title='Scopes' required submitOnEnter={false}>
          {(aria) => (
            <ChipDropdown
              {...aria}
              id={scopesTriggerId}
              aria-labelledby={`${aria['aria-labelledby']} ${scopesTriggerId}`}
              align='start'
              fullWidth
              multiple
              options={scopeOptions}
              value={scopes}
              onChange={setScopes}
              allLabel='Select scopes'
              showAllOption={false}
            />
          )}
        </ChipModalField>
      )}
      {canChooseAccess && (
        <ChipModalField type='custom' title={canChooseScopes ? 'General API access' : 'Access'}>
          {(aria) => (
            <ChipSwitch
              {...aria}
              value={access}
              onChange={setAccess}
              options={[
                { value: 'write', label: 'Full access' },
                { value: 'read', label: 'Read only' },
              ]}
            />
          )}
        </ChipModalField>
      )}
    </CreateKeyModal>
  )
}
