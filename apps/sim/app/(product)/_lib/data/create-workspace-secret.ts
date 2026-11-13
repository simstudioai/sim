'use client'

import { isCredentialEnvKey, normalizeCredentialEnvKey } from '@/lib/api/contracts/credentials'
import { useCreateWorkspaceCredential, useWorkspaceCredentials } from '@/hooks/queries/credentials'
import { useUpsertWorkspaceEnvironment } from '@/hooks/queries/environment'

interface WorkspaceSecretDraft {
  name: string
  value: string
  description?: string
}

/**
 * Saves a new workspace secret from Connect. The value goes into the workspace's secrets, which
 * creates its `env_workspace` credential in the same transaction; the credential create that follows
 * finds that credential by name and records the description, so nothing can leave a credential
 * without a value behind it. A name is checked before anything is written: one no secret can carry
 * would be stored all the same, and one another secret holds would overwrite that secret's value.
 */
export function useCreateWorkspaceSecret(workspaceId: string) {
  const credentials = useWorkspaceCredentials({ workspaceId })
  const upsert = useUpsertWorkspaceEnvironment()
  const create = useCreateWorkspaceCredential()
  const taken = new Set(
    credentials.data?.flatMap((credential) =>
      credential.type === 'env_workspace' && credential.envKey ? [credential.envKey] : []
    )
  )

  return {
    /** Whether the workspace's secret names have been read, so a taken one can be refused. */
    ready: credentials.isSuccess,
    /** Why a name cannot be saved, or `undefined` when it can. */
    nameError(name: string): string | undefined {
      const key = normalizeCredentialEnvKey(name)
      if (!key) return 'Enter a name.'
      if (!isCredentialEnvKey(key)) return 'Use only letters, numbers and underscores.'
      if (taken.has(key)) return 'A secret with this name already exists.'
      return undefined
    },
    async save({ name, value, description }: WorkspaceSecretDraft) {
      const envKey = normalizeCredentialEnvKey(name)
      const note = description?.trim()
      await upsert.mutateAsync({ workspaceId, variables: { [envKey]: value } })
      await create.mutateAsync({
        workspaceId,
        type: 'env_workspace',
        envKey,
        ...(note ? { description: note } : {}),
      })
    },
  }
}
