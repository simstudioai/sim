import { useRef } from 'react'
import { toast } from '@sim/emcn'
import {
  type QueryClient,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { toastError } from '@/lib/api/client/error-toast'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson, requestRaw } from '@/lib/api/client/request'
import type { ContractJsonResponse } from '@/lib/api/contracts'
import {
  configurePeopleSyncContract,
  disconnectPeopleSyncContract,
  exportPeopleSyncIssuesContract,
  getPeopleSyncContract,
  type PeopleSyncConfig,
  type PeopleSyncStatus,
  previewPeopleSyncIssuesContract,
  runPeopleSyncContract,
} from '@/lib/api/contracts/people-sync'
import { fileNameFromDisposition, saveBlob } from '@/lib/uploads/client/download'
import { peopleKeys } from '@/hooks/queries/people'

const SYNC_STATUS_STALE_TIME = 5_000
const SYNC_ISSUES_STALE_TIME = 30_000
const ACTIVE_SYNC_POLL_MS = 2_500
const IDLE_SYNC_POLL_MS = 30_000
const syncKeys = {
  all: ['people-directory-sync'] as const,
  organization: (organizationId: string) => [...syncKeys.all, organizationId] as const,
  status: (organizationId: string) => [...syncKeys.organization(organizationId), 'status'] as const,
  actions: (organizationId: string) =>
    [...syncKeys.organization(organizationId), 'action'] as const,
  issues: (organizationId: string) => [...syncKeys.organization(organizationId), 'issues'] as const,
}

type SyncResult = ContractJsonResponse<typeof getPeopleSyncContract>

function isDirectorySyncAccessError(error: unknown) {
  return isApiClientError(error) && [401, 403, 404].includes(error.status)
}

function refreshPublishedPeople(client: QueryClient, organizationId: string, result: SyncResult) {
  const previous = client.getQueryData<SyncResult>(syncKeys.status(organizationId))
  if ((previous?.sync?.lastSuccessAt ?? null) !== (result.sync?.lastSuccessAt ?? null)) {
    // A closed warnings view would reopen on the last publish's accounts; an open one refetches.
    client.removeQueries({ queryKey: syncKeys.issues(organizationId), type: 'inactive' })
    return Promise.all([
      client.invalidateQueries({ queryKey: peopleKeys.organization(organizationId) }),
      client.invalidateQueries({ queryKey: syncKeys.issues(organizationId) }),
    ])
  }
}

export function usePeopleSyncStatus(organizationId: string, enabled = true) {
  const client = useQueryClient()
  return useQuery({
    enabled,
    queryKey: syncKeys.status(organizationId),
    queryFn: async ({ signal }) => {
      const result = await requestJson(getPeopleSyncContract, {
        params: { id: organizationId },
        signal,
      })
      if (!signal.aborted) void refreshPublishedPeople(client, organizationId, result)
      return result
    },
    staleTime: SYNC_STATUS_STALE_TIME,
    refetchInterval: (query) => {
      const sync = query.state.data?.sync
      const error = query.state.error
      if (error) return isDirectorySyncAccessError(error) ? false : IDLE_SYNC_POLL_MS
      if (!sync) return false
      if (sync.retryAt) return IDLE_SYNC_POLL_MS
      return sync.state === 'syncing' || sync.state === 'queued'
        ? ACTIVE_SYNC_POLL_MS
        : IDLE_SYNC_POLL_MS
    },
  })
}

/** The first few kept and skipped accounts; the status holds the full counts. */
export function usePeopleSyncIssues(organizationId: string) {
  return useQuery({
    queryKey: syncKeys.issues(organizationId),
    queryFn: ({ signal }) =>
      requestJson(previewPeopleSyncIssuesContract, { params: { id: organizationId }, signal }),
    staleTime: SYNC_ISSUES_STALE_TIME,
  })
}

/**
 * Downloads every sync warning as CSV, noting when the export hit its row cap. The download is
 * handled at the mutation level so it still completes if the warnings view closes first.
 */
export function useExportPeopleSyncIssues(organizationId: string) {
  return useMutation({
    mutationFn: async () => {
      const response = await requestRaw(exportPeopleSyncIssuesContract, {
        params: { id: organizationId },
      })
      return {
        blob: await response.blob(),
        fileName: fileNameFromDisposition(response, 'directory-sync-warnings.csv'),
        truncated: response.headers.get('X-Export-Truncated') === '1',
      }
    },
    onSuccess: ({ blob, fileName, truncated }) => {
      if (truncated) toast.info('Only the first 100,000 warnings were exported')
      saveBlob(blob, fileName)
    },
    onError: (error) => toastError("Couldn't export sync warnings", error),
  })
}

export function usePeopleSyncActions(organizationId: string) {
  const client = useQueryClient()
  // Only the action name may enter the mutation cache or its devtools.
  const nextConfig = useRef<PeopleSyncConfig | null>(null)
  const mutationKey = syncKeys.actions(organizationId)
  const pending = useIsMutating({ mutationKey }) > 0
  const mutation = useMutation({
    mutationKey,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    mutationFn: (
      action: 'configure' | 'run' | 'disconnect'
    ): Promise<{ sync: PeopleSyncStatus | null }> => {
      const params = { id: organizationId }
      if (action === 'run') return requestJson(runPeopleSyncContract, { params })
      if (action === 'disconnect') return requestJson(disconnectPeopleSyncContract, { params })
      const body = nextConfig.current
      nextConfig.current = null
      if (!body) throw new Error('Choose a directory connection')
      return requestJson(configurePeopleSyncContract, { params, body })
    },
    onSuccess: async (result, action) => {
      const queryKey = syncKeys.status(organizationId)
      await client.cancelQueries({ queryKey })
      // A sync can publish while the disconnect is in flight, so its last-success time can't say
      // whether the cached people still exist.
      // The disconnect also deleted the connection's warnings.
      if (action === 'disconnect')
        client.removeQueries({ queryKey: syncKeys.issues(organizationId) })
      const refreshed =
        action === 'disconnect'
          ? client.invalidateQueries({ queryKey: peopleKeys.organization(organizationId) })
          : refreshPublishedPeople(client, organizationId, result)
      client.setQueryData(queryKey, result)
      await refreshed
    },
    onError: () => client.invalidateQueries({ queryKey: syncKeys.status(organizationId) }),
    onSettled: () => {
      nextConfig.current = null
    },
  })
  function submit(
    action: 'configure' | 'run' | 'disconnect',
    config?: PeopleSyncConfig,
    onSuccess?: () => void,
    onError?: (error: Error) => void
  ) {
    if (client.isMutating({ mutationKey }) > 0) return
    nextConfig.current = config ?? null
    mutation.mutate(action, { onSuccess: () => onSuccess?.(), onError })
  }
  return {
    configure: (config: PeopleSyncConfig, onSuccess: () => void) =>
      submit('configure', config, onSuccess),
    run: () => submit('run'),
    disconnect: (onSuccess: () => void, onError?: (error: Error) => void) =>
      submit('disconnect', undefined, onSuccess, onError),
    pending,
    action: mutation.isPending ? mutation.variables : null,
    error: mutation.error,
    reset: mutation.reset,
  }
}
