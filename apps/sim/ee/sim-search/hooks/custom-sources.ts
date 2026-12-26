import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  createCustomSourceContract,
  type CustomSourceConnectionBody,
  getCustomSourceContract,
  getCustomSourceSearchContract,
  inspectCustomSourceContract,
  listCustomSourcesContract,
  refreshCustomSourceToolsContract,
  removeCustomSourceContract,
  removeCustomSourceIconContract,
  removeCustomSourceSearchContract,
  type SaveCustomSourceSearchBody,
  saveCustomSourceSearchContract,
  setCustomSourceOnContract,
  type SortCustomSourceToolsBody,
  sortCustomSourceToolsContract,
  tryCustomSourceSearchContract,
  updateCustomSourceContract,
} from '@/lib/api/contracts/custom-search-sources'
import { validateLogoFile } from '@/lib/uploads/client/logo-file'
import { uploadInternalFileSession } from '@/lib/uploads/client/session-upload'
import { assistantActionKeys } from '@/hooks/queries/assistant-actions'
import {
  CUSTOM_SOURCES_STALE_TIME,
  customSourceKeys,
} from '@/hooks/queries/utils/custom-source-keys'
import { organizationAccountsKeys } from '@/hooks/queries/utils/organization-accounts-keys'
import { resetOrganizationSearchAccess } from '@/hooks/queries/utils/reset-organization-search-access'

export function useCustomSources(organizationId: string) {
  return useQuery({
    queryKey: customSourceKeys.list(organizationId),
    enabled: Boolean(organizationId),
    staleTime: CUSTOM_SOURCES_STALE_TIME,
    queryFn: async ({ signal }) =>
      (await requestJson(listCustomSourcesContract, { params: { id: organizationId }, signal }))
        .sources,
  })
}

export function useCustomSource(organizationId: string, sourceId: string) {
  return useQuery({
    queryKey: customSourceKeys.detail(organizationId, sourceId),
    enabled: Boolean(organizationId && sourceId),
    staleTime: CUSTOM_SOURCES_STALE_TIME,
    queryFn: async ({ signal }) =>
      (
        await requestJson(getCustomSourceContract, {
          params: { id: organizationId, sourceId },
          signal,
        })
      ).source,
  })
}

/** Refreshes the source, and what its state lets people connect, use and find. */
function refreshCustomSources(queryClient: QueryClient, organizationId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: customSourceKeys.organization(organizationId) }),
    queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.detail(organizationId) }),
    queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.personal() }),
    queryClient.invalidateQueries({ queryKey: assistantActionKeys.permissions() }),
    resetOrganizationSearchAccess(queryClient, organizationId),
  ])
}

export function useInspectCustomSource(organizationId: string) {
  return useMutation({
    mutationFn: (url: string) =>
      requestJson(inspectCustomSourceContract, { params: { id: organizationId }, body: { url } }),
  })
}

/** Saves the connection form: a new source, or changes to the one named. */
export function useSaveCustomSource(organizationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      existing,
      connection,
    }: {
      existing: { sourceId: string; configVersion: number } | null
      connection: CustomSourceConnectionBody
    }) => {
      if (!existing)
        return {
          sourceId: (
            await requestJson(createCustomSourceContract, {
              params: { id: organizationId },
              body: connection,
            })
          ).sourceId,
          reconnect: false,
        }
      const { reconnect } = await requestJson(updateCustomSourceContract, {
        params: { id: organizationId, sourceId: existing.sourceId },
        body: { ...connection, configVersion: existing.configVersion },
      })
      return { sourceId: existing.sourceId, reconnect }
    },
    /** A refusal can mean someone else changed the source, so it is read again either way. */
    onSettled: () => refreshCustomSources(queryClient, organizationId),
  })
}

export function useUploadCustomSourceIcon(organizationId: string, sourceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (file: File) => {
      const validationError = validateLogoFile(file)
      if (validationError) throw new Error(validationError)
      return uploadInternalFileSession({
        purpose: 'search_source_icon',
        organizationId,
        sourceId,
        file,
      })
    },
    onSettled: () => refreshCustomSources(queryClient, organizationId),
  })
}

export function useRemoveCustomSourceIcon(organizationId: string, sourceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      requestJson(removeCustomSourceIconContract, { params: { id: organizationId, sourceId } }),
    onSettled: () => refreshCustomSources(queryClient, organizationId),
  })
}

export function useSortCustomSourceTools(organizationId: string, sourceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (tools: SortCustomSourceToolsBody['tools']) =>
      requestJson(sortCustomSourceToolsContract, {
        params: { id: organizationId, sourceId },
        body: { tools },
      }),
    /** A refusal means the page shows an old tool list, so it is read again either way. */
    onSettled: () => refreshCustomSources(queryClient, organizationId),
  })
}

export function useRefreshCustomSourceTools(organizationId: string, sourceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      requestJson(refreshCustomSourceToolsContract, { params: { id: organizationId, sourceId } }),
    onSettled: () => refreshCustomSources(queryClient, organizationId),
  })
}

export function useSetCustomSourceOn(organizationId: string, sourceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (on: boolean) =>
      requestJson(setCustomSourceOnContract, {
        params: { id: organizationId, sourceId },
        body: { on },
      }),
    onSuccess: () => refreshCustomSources(queryClient, organizationId),
  })
}

export function useRemoveCustomSource(organizationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (sourceId: string) =>
      requestJson(removeCustomSourceContract, { params: { id: organizationId, sourceId } }),
    onSuccess: async (_data, sourceId) => {
      queryClient.removeQueries({ queryKey: customSourceKeys.detail(organizationId, sourceId) })
      await refreshCustomSources(queryClient, organizationId)
    },
  })
}

export function useCustomSourceSearch(organizationId: string, sourceId: string) {
  return useQuery({
    queryKey: customSourceKeys.search(organizationId, sourceId),
    enabled: Boolean(organizationId && sourceId),
    staleTime: CUSTOM_SOURCES_STALE_TIME,
    queryFn: ({ signal }) =>
      requestJson(getCustomSourceSearchContract, {
        params: { id: organizationId, sourceId },
        signal,
      }),
  })
}

export function useTryCustomSourceSearch(organizationId: string, sourceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: Pick<SaveCustomSourceSearchBody, 'queries'>) =>
      requestJson(tryCustomSourceSearchContract, {
        params: { id: organizationId, sourceId },
        body,
      }),
    /** Trying the saved setup clears a warning that no longer holds. */
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: customSourceKeys.search(organizationId, sourceId),
      }),
  })
}

export function useSaveCustomSourceSearch(organizationId: string, sourceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: SaveCustomSourceSearchBody) =>
      requestJson(saveCustomSourceSearchContract, {
        params: { id: organizationId, sourceId },
        body,
      }),
    onSettled: () => refreshCustomSources(queryClient, organizationId),
  })
}

export function useRemoveCustomSourceSearch(organizationId: string, sourceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (expectedRevision: number) =>
      requestJson(removeCustomSourceSearchContract, {
        params: { id: organizationId, sourceId },
        query: { expectedRevision },
      }),
    onSettled: () => refreshCustomSources(queryClient, organizationId),
  })
}
