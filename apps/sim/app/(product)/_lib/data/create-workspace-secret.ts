'use client'

import { isCredentialEnvKey, normalizeCredentialEnvKey } from '@/lib/api/contracts/credentials'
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
    /** Why a name cannot be saved, or `undefined` when it can. */
    nameError(name: string): string | undefined {
      const key = normalizeCredentialEnvKey(name)
      if (!key) return 'Enter a name.'
      if (!isCredentialEnvKey(key)) return 'Use only letters, numbers and underscores.'
      if (taken.has(key)) return 'A secret with this name already exists.'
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
