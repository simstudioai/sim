import { createLogger } from '@sim/logger'
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  removeWorkspaceEnvironmentContract,
  savePersonalEnvironmentContract,
  upsertWorkspaceEnvironmentContract,
  workspaceEnvironmentConflictSchema,
} from '@/lib/api/contracts/environment'
import type { ContractBodyInput } from '@/lib/api/contracts/types'
import type { WorkspaceEnvironmentData } from '@/lib/environment/api'
import { fetchPersonalEnvironment, fetchWorkspaceEnvironment } from '@/lib/environment/api'
import { invalidateSelectorQueries } from '@/hooks/queries/utils/selector-keys'

const logger = createLogger('EnvironmentQueries')

/**
 * Query key factories for environment variable queries
 */
const PERSONAL_ENVIRONMENT_STALE_TIME = 60 * 1000
const WORKSPACE_ENVIRONMENT_STALE_TIME = 60 * 1000

export const environmentKeys = {
  all: ['environment'] as const,
  personal: () => [...environmentKeys.all, 'personal'] as const,
  workspaces: () => [...environmentKeys.all, 'workspace'] as const,
  workspace: (workspaceId: string) => [...environmentKeys.workspaces(), workspaceId] as const,
}

export function personalEnvironmentQueryOptions() {
  return queryOptions({
    queryKey: environmentKeys.personal(),
    queryFn: ({ signal }) => fetchPersonalEnvironment(signal),
    staleTime: PERSONAL_ENVIRONMENT_STALE_TIME,
    retryOnMount: true,
    // Pinned off (not inheriting the desktop QueryClient default): the secrets
    // manager seeds an editable form from this data, so a background focus
    // refetch during a concurrent edit would drop the user's unsaved rows.
    refetchOnWindowFocus: false,
  })
}

export function workspaceEnvironmentQueryOptions(workspaceId: string) {
  return queryOptions({
    queryKey: environmentKeys.workspace(workspaceId),
    queryFn: ({ signal }) => fetchWorkspaceEnvironment(workspaceId, signal),
    staleTime: WORKSPACE_ENVIRONMENT_STALE_TIME,
    retryOnMount: true,
    // See personalEnvironmentQueryOptions: seeds an editable form, so a focus refetch
    // during a concurrent workspace-env edit must not clobber unsaved rows.
    refetchOnWindowFocus: false,
  })
}

/**
 * Hook to fetch personal environment variables
 */
export function usePersonalEnvironment(options?: { enabled?: boolean }) {
  return useQuery({
    ...personalEnvironmentQueryOptions(),
    enabled: options?.enabled ?? true,
  })
}

/**
 * Hook to fetch workspace environment variables
 */
export function useWorkspaceEnvironment<TData = WorkspaceEnvironmentData>(
  workspaceId: string,
  options?: { enabled?: boolean; select?: (data: WorkspaceEnvironmentData) => TData }
) {
  return useQuery({
    ...workspaceEnvironmentQueryOptions(workspaceId),
    enabled: Boolean(workspaceId) && (options?.enabled ?? true),
    select: options?.select,
  })
}

/**
 * Save personal environment variables mutation
 */
type SavePersonalEnvironmentParams = ContractBodyInput<typeof savePersonalEnvironmentContract>

export function useSavePersonalEnvironment() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ variables }: SavePersonalEnvironmentParams) => {
      await requestJson(savePersonalEnvironmentContract, { body: { variables } })

      logger.info('Saved personal environment variables')
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: environmentKeys.personal() }),
        queryClient.invalidateQueries({ queryKey: environmentKeys.workspaces() }),
        invalidateSelectorQueries(queryClient),
      ])
    },
  })
}

/**
 * Upsert workspace environment variables mutation
 */
type UpsertWorkspaceEnvironmentParams = { workspaceId: string } & ContractBodyInput<
  typeof upsertWorkspaceEnvironmentContract
>

export function useUpsertWorkspaceEnvironment() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      workspaceId,
      variables,
      expectUnset,
    }: UpsertWorkspaceEnvironmentParams) => {
      const data = await requestJson(upsertWorkspaceEnvironmentContract, {
        params: { id: workspaceId },
        body: { variables, expectUnset },
      })
      logger.info(`Upserted workspace environment variables for workspace: ${workspaceId}`)
      return data
    },
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: environmentKeys.workspace(variables.workspaceId),
        }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}

/** The `expectUnset` names a workspace save was refused for; empty for any other failure. */
export function getAlreadySetNames(error: unknown): string[] {
  if (!isApiClientError(error)) return []
  return workspaceEnvironmentConflictSchema.safeParse(error.body).data?.alreadySet ?? []
}

/**
 * Remove workspace environment variables mutation
 */
type RemoveWorkspaceEnvironmentParams = { workspaceId: string } & ContractBodyInput<
  typeof removeWorkspaceEnvironmentContract
>

export function useRemoveWorkspaceEnvironment() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ workspaceId, keys }: RemoveWorkspaceEnvironmentParams) => {
      const data = await requestJson(removeWorkspaceEnvironmentContract, {
        params: { id: workspaceId },
        body: { keys },
      })
      logger.info(`Removed ${keys.length} workspace environment keys for workspace: ${workspaceId}`)
      return data
    },
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: environmentKeys.workspace(variables.workspaceId),
        }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}
