'use client'

import { useMemo, useState } from 'react'
import { isGeneralApiScope, type PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import {
  ActivityRow,
  Chip,
  ChipConfirmModal,
  ChipTag,
  Label,
  Switch,
  toast,
  Tooltip,
} from '@sim/emcn'
import { CircleInfo, Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useParams } from 'next/navigation'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import type { ApiKey } from '@/lib/api/contracts/api-keys'
import { useSession } from '@/lib/auth/client'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import { useOptionalWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  apiKeyTags,
  formatApiKeyCaption,
} from '@/app/workspace/[workspaceId]/settings/components/api-keys/utils'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import type { SettingsAction } from '@/app/workspace/[workspaceId]/settings/components/settings-header/settings-header'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useUserPermissionConfig } from '@/ee/access-control/hooks/permission-groups'
import type { ApiKeyScope } from '@/hooks/queries/api-key-list'
import {
  useApiKeys,
  useDeleteApiKey,
  useUpdateWorkspaceApiKeySettings,
} from '@/hooks/queries/api-keys'
import { CreateApiKeyModal } from './components'

const logger = createLogger('ApiKeys')

/** Stable empty references so memoized derivations don't re-run while data loads. */
const EMPTY_KEYS: ApiKey[] = []
const EMPTY_KEY_NAMES: string[] = []
const EMPTY_SCOPES: PersonalApiKeyScope[] = []

/** Copies an API key's name and confirms with a toast. */
function copyKeyName(name: string) {
  void navigator.clipboard.writeText(name)
  toast.success('Copied name to clipboard')
}

interface ApiKeyRowBadgeProps {
  apiKey: ApiKey
}

/** The row caption: last use and expiry, after tags for what the key may do. */
function ApiKeyRowBadge({ apiKey }: ApiKeyRowBadgeProps) {
  return (
    <span className='flex items-center gap-2'>
      {apiKeyTags(apiKey).map((tag) => (
        <ChipTag key={tag} variant='gray'>
          {tag}
        </ChipTag>
      ))}
      <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
        {formatApiKeyCaption(apiKey)}
      </span>
    </span>
  )
}

interface ApiKeyRowProps {
  apiKey: ApiKey
  onDelete: () => void
  /** When false, Delete is disabled (e.g. non-admins on workspace keys). */
  canDelete?: boolean
  /** Shown under the key when a workspace key of the same name overrides it. */
  conflict?: boolean
}

/** A read-only API key row: tags and last use on the right, then Delete and Copy name. */
function ApiKeyRow({ apiKey, onDelete, canDelete = true, conflict = false }: ApiKeyRowProps) {
  return (
    <ActivityRow
      readOnly
      density='comfortable'
      title={apiKey.name}
      detail={
        conflict ? (
          <>
            <span className='block truncate'>{apiKey.displayKey}</span>
            <span className='block text-[var(--text-error)]'>
              Workspace API key with the same name overrides this. Rename your personal key to use
              it.
            </span>
          </>
        ) : (
          apiKey.displayKey
        )
      }
      textMetadata={<ApiKeyRowBadge apiKey={apiKey} />}
      actions={
        <>
          <Chip
            disabled={!canDelete}
            onClick={onDelete}
            className={DESTRUCTIVE_HOVER_CLASS}
            aria-label={`Delete ${apiKey.name}`}
          >
            Delete
          </Chip>
          <Chip onClick={() => copyKeyName(apiKey.name)} aria-label={`Copy name of ${apiKey.name}`}>
            Copy name
          </Chip>
        </>
      }
    />
  )
}

interface ApiKeysProps {
  scope?: ApiKeyScope
}

export function ApiKeys({ scope: requestedScope = 'workspace' }: ApiKeysProps) {
  const { data: session } = useSession()
  const userId = session?.user?.id
  const params = useParams<{ workspaceId?: string }>()
  const workspaceId = (params?.workspaceId as string) || ''
  const hostContext = useOptionalWorkspaceHostContext()
  const workspacePermissions = useUserPermissionsContext()
  /**
   * The raw group config, not `usePermissionConfig` — that hook also projects
   * block and model availability, which would pull the block registry into this
   * settings page's module graph for one boolean.
   */
  const permissionConfigQuery = useUserPermissionConfig(workspaceId)

  /** A group that withholds API keys leaves only the viewer's own: the workspace's are refused. */
  const scope: ApiKeyScope =
    requestedScope === 'combined' &&
    capabilityDeniedBy('api_keys.manage', permissionConfigQuery.data?.config ?? null)
      ? 'personal'
      : requestedScope
  const isWorkspaceScope = scope === 'workspace'
  const isPersonalScope = scope === 'personal'
  const isCombinedScope = scope === 'combined'
  const showsWorkspaceKeys = isWorkspaceScope || isCombinedScope
  const showsPersonalKeys = isPersonalScope || isCombinedScope
  const canManageWorkspaceKeys = canMutateWorkspaceSettingsSection('api-keys', workspacePermissions)

  const {
    data: apiKeysData,
    isLoading: isLoadingKeys,
    error: apiKeysError,
    refetch: refetchApiKeys,
  } = useApiKeys(workspaceId, scope, {
    enabled: requestedScope !== 'combined' || !permissionConfigQuery.isLoading,
  })
  const deleteApiKeyMutation = useDeleteApiKey()
  const updateSettingsMutation = useUpdateWorkspaceApiKeySettings()

  const workspaceKeys = apiKeysData?.workspaceKeys ?? EMPTY_KEYS
  const personalKeys = apiKeysData?.personalKeys ?? EMPTY_KEYS
  const conflicts = apiKeysData?.conflicts ?? EMPTY_KEY_NAMES
  const conflictNames = useMemo(() => new Set(conflicts), [conflicts])
  const isLoading = isLoadingKeys || permissionConfigQuery.isLoading

  /**
   * Both layers have to agree. The workspace column is the coarse switch every
   * workspace has; the permission group narrows it for one cohort inside an
   * enterprise organization. The server combines them the same way, so offering
   * a key type here that it would refuse is the only failure worth avoiding —
   * which is why the policy fails closed while its query is pending or errored,
   * rather than treating an unanswered question as an unrestricted answer.
   * `useUserPermissionConfig` retries and refetches on remount, which is what
   * makes the gate self-healing rather than sticky.
   *
   * `isSuccess` and not `isSuccess && !isFetching`, on purpose. A background
   * refetch of an already-answered policy keeps the cached answer, and the
   * fail-closed window that matters — the first load, where there is nothing
   * cached — is already covered because `isSuccess` is false until the first
   * response. Re-closing on every refetch would instead blank the personal-key
   * affordance and flip the create default to `workspace` on each window focus,
   * for a policy that changes on the order of never. This gate is the
   * affordance; `/api/workspaces/[id]/api-keys` is the enforcement, and it
   * re-reads the group on the request itself, so the seconds of staleness cost
   * a user a refused create at worst.
   *
   * The `!workspaceId` arm covers the account plane, which renders this
   * component as `scope='personal'` outside `/workspace/[workspaceId]`: the
   * hook is disabled there and nothing reads the result — a personal key is
   * not a workspace's to withhold, and `/api/users/me/api-keys` remains the
   * enforcement for the user-global `api_keys.manage` policy.
   */
  const permissionPolicyReady = !workspaceId || permissionConfigQuery.isSuccess

  /**
   * The stored workspace column alone. The admin switch below binds to this,
   * not to the combined policy — a group's `disablePersonalApiKeys` must not
   * render the stored setting as off, or toggling it "on" fires a successful
   * mutation with no visible effect.
   */
  const storedAllowPersonalApiKeys = hostContext?.workspace.allowPersonalApiKeys ?? true

  const allowPersonalApiKeys =
    storedAllowPersonalApiKeys &&
    permissionPolicyReady &&
    !capabilityDeniedBy('personal_api_key.use', permissionConfigQuery.data?.config ?? null)

  /**
   * A workspace that refuses personal keys refuses only the General API: Search and the Assistant
   * belong to the organization.
   */
  const offeredScopes = (apiKeysData?.availableScopes ?? EMPTY_SCOPES).filter(
    (keyScope) => allowPersonalApiKeys || !isGeneralApiScope(keyScope)
  )
  const canCreatePersonalKeys = showsPersonalKeys && offeredScopes.length > 0

  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false)
  const [deleteKey, setDeleteKey] = useState<ApiKey | null>(null)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [searchTerm, setSearchTerm] = useSettingsSearch()

  const defaultKeyType = isPersonalScope || canCreatePersonalKeys ? 'personal' : 'workspace'
  const createButtonDisabled =
    isLoading ||
    (Boolean(apiKeysError) && apiKeysData === undefined) ||
    (!canCreatePersonalKeys && !(showsWorkspaceKeys && canManageWorkspaceKeys))

  const filteredWorkspaceKeys = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    const result: { key: ApiKey; originalIndex: number }[] = []
    for (let index = 0; index < workspaceKeys.length; index++) {
      const key = workspaceKeys[index]
      if (term === '' || key.name.toLowerCase().includes(term)) {
        result.push({ key, originalIndex: index })
      }
    }
    return result
  }, [workspaceKeys, searchTerm])

  const filteredPersonalKeys = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    const result: { key: ApiKey; originalIndex: number }[] = []
    for (let index = 0; index < personalKeys.length; index++) {
      const key = personalKeys[index]
      if (term === '' || key.name.toLowerCase().includes(term)) {
        result.push({ key, originalIndex: index })
      }
    }
    return result
  }, [personalKeys, searchTerm])

  const handleDeleteKey = async () => {
    if (!userId || !deleteKey) return

    try {
      setShowDeleteDialog(false)
      setDeleteKey(null)

      const keyType =
        scope === 'combined'
          ? workspaceKeys.some((key) => key.id === deleteKey.id)
            ? 'workspace'
            : 'personal'
          : scope

      await deleteApiKeyMutation.mutateAsync({
        workspaceId,
        keyId: deleteKey.id,
        keyType,
      })
    } catch (error) {
      logger.error('Error deleting API key:', { error })
      refetchApiKeys()
    }
  }

  const actions: SettingsAction[] = [
    {
      text: 'Create API key',
      icon: Plus,
      variant: 'primary',
      onSelect: () => {
        if (createButtonDisabled) return
        setIsCreateDialogOpen(true)
      },
      disabled: createButtonDisabled,
    },
  ]

  return (
    <>
      <SettingsPanel
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search API keys...',
        }}
        actions={actions}
      >
        {apiKeysError && apiKeysData === undefined ? (
          <SettingsEmptyState>
            {getErrorMessage(apiKeysError, 'Failed to load API keys')}
          </SettingsEmptyState>
        ) : isLoading ? null : personalKeys.length === 0 && workspaceKeys.length === 0 ? (
          <SettingsEmptyState>No API keys yet</SettingsEmptyState>
        ) : (
          <div className='flex flex-col gap-8'>
            {showsWorkspaceKeys && (!searchTerm.trim() || filteredWorkspaceKeys.length > 0) && (
              <SettingsList title='Workspace' empty='No workspace API keys yet'>
                {filteredWorkspaceKeys.map(({ key }) => (
                  <ApiKeyRow
                    key={key.id}
                    apiKey={key}
                    onDelete={() => {
                      setDeleteKey(key)
                      setShowDeleteDialog(true)
                    }}
                    canDelete={canManageWorkspaceKeys}
                  />
                ))}
              </SettingsList>
            )}

            {showsPersonalKeys && (!searchTerm.trim() || filteredPersonalKeys.length > 0) && (
              <SettingsList title='Personal' empty='No personal API keys yet'>
                {filteredPersonalKeys.map(({ key }) => (
                  <ApiKeyRow
                    key={key.id}
                    apiKey={key}
                    conflict={conflictNames.has(key.name)}
                    onDelete={() => {
                      setDeleteKey(key)
                      setShowDeleteDialog(true)
                    }}
                  />
                ))}
              </SettingsList>
            )}

            {searchTerm.trim() &&
              filteredPersonalKeys.length === 0 &&
              filteredWorkspaceKeys.length === 0 &&
              (personalKeys.length > 0 || workspaceKeys.length > 0) && (
                <SettingsEmptyState variant='inline'>
                  No API keys found matching "{searchTerm}"
                </SettingsEmptyState>
              )}
          </div>
        )}

        {showsWorkspaceKeys && !isLoading && canManageWorkspaceKeys && (
          <Tooltip.Provider delayDuration={150}>
            <SettingsSection label='Permissions'>
              <div className='flex items-center justify-between'>
                <div className='flex items-center gap-2'>
                  <Label htmlFor='allow-personal-api-keys'>Allow personal API keys</Label>
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <Chip leftIcon={CircleInfo} aria-label='About personal API keys' />
                    </Tooltip.Trigger>
                    <Tooltip.Content side='top' className='max-w-xs text-sm'>
                      Hosted usage is billed to this workspace and counts toward the key owner’s
                      limit.
                    </Tooltip.Content>
                  </Tooltip.Root>
                </div>
                <Switch
                  id='allow-personal-api-keys'
                  checked={storedAllowPersonalApiKeys}
                  disabled={!canManageWorkspaceKeys || updateSettingsMutation.isPending}
                  onCheckedChange={async (checked) => {
                    try {
                      await updateSettingsMutation.mutateAsync({
                        workspaceId,
                        allowPersonalApiKeys: checked,
                      })
                    } catch (error) {
                      logger.error('Error updating workspace settings:', { error })
                    }
                  }}
                />
              </div>
            </SettingsSection>
          </Tooltip.Provider>
        )}
      </SettingsPanel>

      <CreateApiKeyModal
        open={isCreateDialogOpen}
        onOpenChange={setIsCreateDialogOpen}
        workspaceId={workspaceId}
        existingKeyNames={[...workspaceKeys, ...personalKeys].map((k) => k.name)}
        allowPersonalApiKeys={canCreatePersonalKeys}
        personalScopes={offeredScopes}
        canManageWorkspaceKeys={showsWorkspaceKeys && canManageWorkspaceKeys}
        defaultKeyType={defaultKeyType}
      />

      <ChipConfirmModal
        open={showDeleteDialog}
        onOpenChange={(open) => {
          if (!open) {
            setShowDeleteDialog(false)
            setDeleteKey(null)
          }
        }}
        srTitle='Delete API key'
        title='Delete API key'
        text={[
          'Deleting ',
          { text: deleteKey?.name ?? 'this key', bold: true },
          ' ',
          { text: 'will immediately revoke access for any integrations using it.', error: true },
          ' This cannot be undone.',
        ]}
        confirm={{
          label: 'Delete',
          onClick: handleDeleteKey,
          pending: deleteApiKeyMutation.isPending,
          pendingLabel: 'Deleting...',
        }}
      />
    </>
  )
}
