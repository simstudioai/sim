'use client'

import { useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useParams } from 'next/navigation'
import { type SecretRowAccess, SecretsEditor } from '@/components/secrets/secrets-editor'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useWorkspaceCredentials } from '@/hooks/queries/credentials'
import {
  usePersonalEnvironment,
  useRemoveWorkspaceEnvironment,
  useSavePersonalEnvironment,
  useUpsertWorkspaceEnvironment,
  useWorkspaceEnvironment,
} from '@/hooks/queries/environment'
import { workspaceCredentialKeys } from '@/hooks/queries/utils/credential-keys'

export function SecretsManager() {
  const params = useParams()
  const workspaceId = (params?.workspaceId as string) || ''
  const personal = usePersonalEnvironment()
  const workspace = useWorkspaceEnvironment(workspaceId)
  const savePersonal = useSavePersonalEnvironment()
  const upsertWorkspace = useUpsertWorkspaceEnvironment()
  const removeWorkspace = useRemoveWorkspaceEnvironment()
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const credentialsQuery = useWorkspaceCredentials({
    workspaceId,
    type: 'env_workspace',
    enabled: Boolean(workspaceId),
  })
  const credentials = isBlockingQueryError(credentialsQuery) ? undefined : credentialsQuery.data
  const { userPermissions: permission } = useUserPermissionsContext()
  const queryClient = useQueryClient()
  const isAdmin = permission === 'admin'
  const canCreate = canMutateWorkspaceSettingsSection('secrets', {
    canEdit: isAdmin || permission === 'write',
    canAdmin: isAdmin,
  })
  const readBlocked = isBlockingQueryError(personal) || isBlockingQueryError(workspace)
  const personalVariables = isBlockingQueryError(personal) ? undefined : personal.data
  const workspaceVariables = isBlockingQueryError(workspace) ? undefined : workspace.data?.workspace
  const rowAccess = useMemo(() => {
    const byKey = new Map((credentials ?? []).map((credential) => [credential.envKey, credential]))
    const access = new Map<string, SecretRowAccess>()
    for (const key of Object.keys(workspaceVariables ?? {})) {
      const credential = byKey.get(key)
      access.set(key, {
        canEdit: isAdmin || credential?.role === 'admin',
        canReveal: isAdmin || credential?.role === 'admin' || Boolean(credential?.unredacted),
        description: credential?.description,
        ...(credential
          ? { detailsHref: `/workspace/${workspaceId}/settings/secrets/${credential.id}` }
          : {}),
      })
    }
    return access
  }, [credentials, workspaceVariables, isAdmin, workspaceId])
  const failedRead =
    [personal, workspace].find(isBlockingQueryError) ??
    [personal, workspace, credentialsQuery].find((query) => query.error)
  const loadError = failedRead && (
    <SettingsQueryErrorState
      error={failedRead.error}
      fallback="Couldn't load secrets"
      isRetrying={personal.isFetching || workspace.isFetching || credentialsQuery.isFetching}
      onRetry={() => {
        if (personal.error) void personal.refetch()
        if (workspace.error) void workspace.refetch()
        if (credentialsQuery.error) void credentialsQuery.refetch()
      }}
    />
  )
  if (readBlocked)
    return (
      <SettingsPanel
        search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search secrets…' }}
      >
        {loadError}
      </SettingsPanel>
    )
  return (
    <>
      {loadError}
      <SecretsEditor
        sectionLabel='Workspace'
        workspaceId={workspaceId}
        variables={workspaceVariables}
        canCreate={canCreate}
        rowAccess={rowAccess}
        personal={{
          variables: personalVariables,
          save: async (variables) => {
            try {
              await savePersonal.mutateAsync({ variables })
            } finally {
              void queryClient.invalidateQueries({ queryKey: workspaceCredentialKeys.lists() })
            }
          },
        }}
        save={async ({ upsert, remove }) => {
          try {
            if (Object.keys(upsert).length)
              await upsertWorkspace.mutateAsync({ workspaceId, variables: upsert })
            if (remove.length) await removeWorkspace.mutateAsync({ workspaceId, keys: remove })
          } finally {
            void queryClient.invalidateQueries({ queryKey: workspaceCredentialKeys.lists() })
          }
        }}
        isSaving={savePersonal.isPending || upsertWorkspace.isPending || removeWorkspace.isPending}
      />
    </>
  )
}
