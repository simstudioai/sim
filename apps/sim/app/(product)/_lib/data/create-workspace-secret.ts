'use client'

import { isCredentialEnvKey, normalizeCredentialEnvKey } from '@/lib/api/contracts/credentials'
import { appSecretPrefix } from '@/app/(product)/_lib/integrations/workspace-catalog'
import { useCreateWorkspaceCredential, useWorkspaceCredentials } from '@/hooks/queries/credentials'

interface WorkspaceSecretDraft {
  name: string
  value: string
  description?: string
}

/**
 * Saves a new workspace secret from Connect: one create stores the value and its `env_workspace`
 * credential together, and the server refuses a name another secret holds. The workspace's secret
 * names are read first so a taken or invalid name is flagged before anything is sent.
 */
export function useCreateWorkspaceSecret(workspaceId: string) {
  const credentials = useWorkspaceCredentials({ workspaceId })
  const create = useCreateWorkspaceCredential()
  const taken = new Set(
    credentials.data?.flatMap((credential) =>
      credential.type === 'env_workspace' && credential.envKey ? [credential.envKey] : []
    )
  )

  return {
    /** Whether the workspace's secret names have been read, so a taken one can be refused. */
    ready: credentials.isSuccess,
    /**
     * Why a name cannot be saved, or `undefined` when it can. A secret linked to an app is tied to
     * it by its name, so that name has to start with the app's prefix (`ONEPASSWORD_`).
     */
    nameError(name: string, linkedApp?: { id: string; name: string }): string | undefined {
      const key = normalizeCredentialEnvKey(name)
      if (!key) return 'Enter a name.'
      if (!isCredentialEnvKey(key)) return 'Use only letters, numbers and underscores.'
      if (taken.has(key)) return 'A secret with this name already exists.'
      const prefix = linkedApp && appSecretPrefix(linkedApp.id)
      if (prefix && !key.startsWith(prefix))
        return `Start the name with ${prefix} to link it to ${linkedApp.name}.`
      return undefined
    },
    async save({ name, value, description }: WorkspaceSecretDraft) {
      const note = description?.trim()
      await create.mutateAsync({
        workspaceId,
        type: 'env_workspace',
        envKey: normalizeCredentialEnvKey(name),
        value,
        ...(note ? { description: note } : {}),
      })
    },
  }
}
