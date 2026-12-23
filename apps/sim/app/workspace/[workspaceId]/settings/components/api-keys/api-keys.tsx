'use client'

import { useMemo, useState } from 'react'
import { isGeneralApiScope, type PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import { ChipLink, EmptyLine } from '@sim/emcn'
import { ArrowUpRight, Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { useParams } from 'next/navigation'
import { ResourceLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  getAccountSettingsHref,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { ApiKey } from '@/lib/api/contracts/api-keys'
import { useSession } from '@/lib/auth/client'
import { organizationRoutes } from '@/lib/navigation/paths'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import { useOptionalWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { apiKeyTags } from '@/app/workspace/[workspaceId]/settings/components/api-keys/utils'
import { KeysList } from '@/app/workspace/[workspaceId]/settings/components/keys'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useApiKeys, useDeleteApiKey } from '@/hooks/queries/api-keys'
import { useUserPermissionConfig } from '@/hooks/queries/permission-groups'
import { CreateApiKeyModal } from './components'

const logger = createLogger('ApiKeys')

/** Stable empty references so memoized derivations don't re-run while data loads. */
const EMPTY_KEYS: ApiKey[] = []
const EMPTY_SCOPES: PersonalApiKeyScope[] = []

/** The keys whose name contains the search term. */
function filterByName(keys: ApiKey[], searchTerm: string): ApiKey[] {
  const term = searchTerm.trim().toLowerCase()
  return term === '' ? keys : keys.filter((key) => key.name.toLowerCase().includes(term))
}

interface ApiKeysProps {
  /**
   * `workspace`: this workspace's keys, linking to where the viewer's personal keys live.
   * `personal`: the viewer's own keys, their one home (account settings, also hosted in the
   * organization's Account group).
   */
  scope: 'workspace' | 'personal'
}

export function ApiKeys({ scope }: ApiKeysProps) {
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

  const isWorkspaceScope = scope === 'workspace'
  /** A group that withholds API keys refuses the workspace's: the page keeps only its links. */
  const workspaceKeysDenied =
    isWorkspaceScope &&
    capabilityDeniedBy('api_keys.manage', permissionConfigQuery.data?.config ?? null)
  const canManageWorkspaceKeys =
    isWorkspaceScope &&
    !workspaceKeysDenied &&
    canMutateWorkspaceSettingsSection('api-keys', workspaceRoleCapabilities(workspacePermissions))

  const apiKeysQuery = useApiKeys(workspaceId, scope, {
    enabled: !isWorkspaceScope || (!permissionConfigQuery.isLoading && !workspaceKeysDenied),
  })
  const {
    isLoading: isLoadingKeys,
    error: apiKeysError,
    isFetching: isFetchingKeys,
    refetch: refetchApiKeys,
  } = apiKeysQuery
  const keysFailed = isBlockingQueryError(apiKeysQuery)
  const apiKeysData = keysFailed ? undefined : apiKeysQuery.data
  const deleteApiKeyMutation = useDeleteApiKey()

  const keys =
    (isWorkspaceScope ? apiKeysData?.workspaceKeys : apiKeysData?.personalKeys) ?? EMPTY_KEYS
  const isLoading = isLoadingKeys || (isWorkspaceScope && permissionConfigQuery.isLoading)

  /**
   * A workspace whose stored policy refuses personal keys. The policy is no longer editable;
   * permission groups can only add restrictions.
   */
  const personalKeysRefused = hostContext?.workspace.allowPersonalApiKeys === false

  /**
   * Personal keys are the viewer's own, so they are offered every scope the account may hold;
   * each workspace's policy is enforced where the key is used. The General API is withheld only
   * when no workspace the viewer can reach would accept the key. Search and the Assistant belong
   * to the organization, so they stay.
   */
  const generalApiUsable = apiKeysData?.generalApiUsable ?? true
  const personalScopes = (apiKeysData?.availableScopes ?? EMPTY_SCOPES).filter(
    (keyScope) => generalApiUsable || !isGeneralApiScope(keyScope)
  )
  const canCreate = isWorkspaceScope ? canManageWorkspaceKeys : personalScopes.length > 0

  /** An organization member manages personal keys in the organization's Account group. */
  const personalKeysHref =
    hostContext?.hostOrganizationId && hostContext.viewer.isHostOrganizationMember
      ? organizationRoutes(hostContext.hostOrganizationId).settingsSection('personal-api-keys')
      : getAccountSettingsHref('personal-api-keys')

  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useSettingsSearch()

  const filteredKeys = useMemo(() => filterByName(keys, searchTerm), [keys, searchTerm])

  const revokeKey = async (key: ApiKey) => {
    if (!userId) return
    try {
      await deleteApiKeyMutation.mutateAsync({ workspaceId, keyId: key.id, keyType: scope })
    } catch (error) {
      logger.error('Error deleting API key:', { error })
      toastError("Couldn't revoke API key", error)
      refetchApiKeys()
    }
  }

  /** Create appears once the keys have loaded, and only for a viewer who may create one. */
  const actions: SettingsAction[] =
    apiKeysData !== undefined && canCreate
      ? [
          {
            label: 'New API key',
            icon: Plus,
            variant: 'primary',
            ...(isWorkspaceScope && {
              disabled: Boolean(workspacePermissions.editPausedReason),
              disabledReason: workspacePermissions.editPausedReason,
            }),
            onSelect: () => setIsCreateDialogOpen(true),
          },
        ]
      : []

  return (
    <>
      <SettingsPanel
        search={
          workspaceKeysDenied
            ? undefined
            : { value: searchTerm, onChange: setSearchTerm, placeholder: 'Search API keys…' }
        }
        actions={actions}
      >
        {!workspaceKeysDenied && apiKeysError && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(apiKeysError, "Couldn't load API keys")}
            isRetrying={isFetchingKeys}
            onRetry={() => void refetchApiKeys()}
          />
        )}
        {workspaceKeysDenied || keysFailed ? null : isLoading ? null : searchTerm.trim() &&
          filteredKeys.length === 0 &&
          keys.length > 0 ? (
          <EmptyLine>No matching API keys</EmptyLine>
        ) : (
          <KeysList
            title={isWorkspaceScope ? 'Workspace' : undefined}
            noun='API key'
            empty={isWorkspaceScope ? 'No workspace API keys yet' : 'No personal API keys yet'}
            keys={filteredKeys.map((key) => ({
              ...key,
              tags: apiKeyTags(key),
              canRevoke: !isWorkspaceScope || canManageWorkspaceKeys,
              revokePausedReason: isWorkspaceScope
                ? workspacePermissions.editPausedReason
                : undefined,
            }))}
            onRevoke={revokeKey}
          />
        )}

        {!isWorkspaceScope && !generalApiUsable && (
          <EmptyLine>
            No workspace you can use allows personal API keys for the General API
          </EmptyLine>
        )}

        {isWorkspaceScope && !isLoading && !keysFailed && (
          <SettingsSection label='Personal'>
            <SettingsRow
              label='Personal API keys'
              description={
                personalKeysRefused ? "This workspace doesn't accept personal API keys" : undefined
              }
            >
              <ChipLink
                variant='border-shadow'
                href={personalKeysHref}
                prefetch={false}
                leftIcon={ArrowUpRight}
              >
                Manage
              </ChipLink>
            </SettingsRow>
          </SettingsSection>
        )}
      </SettingsPanel>

      <CreateApiKeyModal
        open={isCreateDialogOpen}
        onOpenChange={setIsCreateDialogOpen}
        workspaceId={workspaceId}
        existingKeyNames={keys.map((k) => k.name)}
        allowPersonalApiKeys={!isWorkspaceScope}
        personalScopes={personalScopes}
        canManageWorkspaceKeys={canManageWorkspaceKeys}
        defaultKeyType={scope}
      />
    </>
  )
}
