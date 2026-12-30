'use client'

import { useState } from 'react'
import { isGeneralApiScope } from '@sim/db/personal-api-key-scopes'
import { Chip, ChipLink, EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  getAccountSettingsHref,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import { useOptionalWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { CreateApiKeyModal } from '@/app/workspace/[workspaceId]/settings/components/api-keys/create-api-key-modal'
import { apiKeyTags } from '@/app/workspace/[workspaceId]/settings/components/api-keys/utils'
import { KeysList } from '@/app/workspace/[workspaceId]/settings/components/keys'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useApiKeys, useDeleteApiKey } from '@/hooks/queries/api-keys'
import { useUserPermissionConfig } from '@/hooks/queries/permission-groups'
import { useUpdateWorkspace } from '@/hooks/queries/workspace'

interface ApiKeysProps {
  /**
   * `workspace`: this workspace's keys, linking to where the viewer's personal keys live.
   * `personal`: the viewer's own keys, their one home (account settings, also hosted in the
   * organization's Account group).
   */
  scope: 'workspace' | 'personal'
}

export function ApiKeys({ scope }: ApiKeysProps) {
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
  const { isLoading: isLoadingKeys, error: apiKeysError } = apiKeysQuery
  const keysFailed = isBlockingQueryError(apiKeysQuery)
  const apiKeysData = keysFailed ? undefined : apiKeysQuery.data
  const deleteApiKeyMutation = useDeleteApiKey()

  const keys = (isWorkspaceScope ? apiKeysData?.workspaceKeys : apiKeysData?.personalKeys) ?? []
  const isLoading = isLoadingKeys || (isWorkspaceScope && permissionConfigQuery.isLoading)

  /**
   * A workspace whose stored policy refuses personal keys. An admin can only allow them again:
   * permission groups restrict personal keys.
   */
  const personalKeysRefused = hostContext?.workspace.allowPersonalApiKeys === false
  const updateWorkspace = useUpdateWorkspace()

  /**
   * Personal keys are the viewer's own, so they are offered every scope the account may hold;
   * each workspace's policy is enforced where the key is used. The General API is withheld only
   * when no workspace the viewer can reach would accept the key. Search and the Assistant belong
   * to the organization, so they stay.
   */
  const generalApiUsable = apiKeysData?.generalApiUsable ?? true
  const personalScopes = (apiKeysData?.availableScopes ?? []).filter(
    (keyScope) => generalApiUsable || !isGeneralApiScope(keyScope)
  )
  const keysLoaded = !isLoading && !keysFailed
  /** Personal keys need the account's scopes, which the read returns. */
  const canCreate = isWorkspaceScope
    ? canManageWorkspaceKeys && !permissionConfigQuery.isLoading
    : !keysLoaded || personalScopes.length > 0

  /** An organization member manages personal keys in the organization's Account group. */
  const personalKeysHref =
    hostContext?.hostOrganizationId && hostContext.viewer.isHostOrganizationMember
      ? organizationRoutes(hostContext.hostOrganizationId).settingsSection('personal-api-keys')
      : getAccountSettingsHref('personal-api-keys')

  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useSettingsSearch()

  const actions: SettingsAction[] = canCreate
    ? [
        {
          label: 'New API key',
          icon: Plus,
          variant: 'primary',
          disabled: !keysLoaded,
          disabledReason: keysLoaded ? undefined : "Keys haven't loaded",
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
          <QueryLoadError
            query={apiKeysQuery}
            fallback={
              isWorkspaceScope ? "Couldn't load API keys" : "Couldn't load personal API keys"
            }
          />
        )}
        {workspaceKeysDenied || keysFailed || isLoading ? null : (
          <KeysList
            title={isWorkspaceScope ? 'Workspace' : undefined}
            noun='API key'
            search={searchTerm}
            empty={isWorkspaceScope ? 'No workspace API keys yet' : 'No personal API keys yet'}
            keys={keys.map((key) => ({
              ...key,
              tags: apiKeyTags(key),
              canRevoke: !isWorkspaceScope || canManageWorkspaceKeys,
            }))}
            onRevoke={(key) =>
              deleteApiKeyMutation.mutateAsync({ workspaceId, keyId: key.id, keyType: scope })
            }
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
              {personalKeysRefused && workspacePermissions.hasAdminRole && (
                <Chip
                  variant='border-shadow'
                  disabled={updateWorkspace.isPending}
                  onClick={() =>
                    updateWorkspace.mutate(
                      { workspaceId, allowPersonalApiKeys: true },
                      { onError: (error) => toastError("Couldn't allow personal API keys", error) }
                    )
                  }
                >
                  {updateWorkspace.isPending ? 'Allowing…' : 'Allow'}
                </Chip>
              )}
              <ChipLink variant='border-shadow' href={personalKeysHref} prefetch={false}>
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
