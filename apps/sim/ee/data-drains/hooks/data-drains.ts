import { createLogger } from '@sim/logger'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type CreateDataDrainBody,
  createDataDrainContract,
  type DataDrainRun,
  deleteDataDrainContract,
  listDataDrainRunsContract,
  listDataDrainsContract,
  type ListedDataDrain,
  runDataDrainContract,
  testDataDrainContract,
  type UpdateDataDrainBody,
  updateDataDrainContract,
} from '@/lib/api/contracts/data-drains'

const DATA_DRAIN_LIST_STALE_TIME = 60 * 1000
const DATA_DRAIN_RUNS_STALE_TIME = 30 * 1000

const logger = createLogger('DataDrainsQueries')

const dataDrainKeys = {
  all: ['data-drains'] as const,
  lists: () => [...dataDrainKeys.all, 'list'] as const,
  list: (organizationId?: string) => [...dataDrainKeys.lists(), organizationId ?? ''] as const,
  runsAll: () => [...dataDrainKeys.all, 'runs'] as const,
  runs: (drainId?: string) => [...dataDrainKeys.runsAll(), drainId ?? ''] as const,
  runsList: (organizationId?: string, drainId?: string, limit?: number) =>
    [...dataDrainKeys.runs(drainId), organizationId ?? '', limit ?? 10] as const,
}

async function fetchDataDrains(
  organizationId: string,
  signal?: AbortSignal
): Promise<ListedDataDrain[]> {
  const { drains } = await requestJson(listDataDrainsContract, {
    params: { id: organizationId },
    signal,
  })
  return drains
}

async function fetchDataDrainRuns(
  organizationId: string,
  drainId: string,
  limit: number | undefined,
  signal?: AbortSignal
): Promise<DataDrainRun[]> {
  const { runs } = await requestJson(listDataDrainRunsContract, {
    params: { id: organizationId, drainId },
    query: limit ? { limit } : undefined,
    signal,
  })
  return runs
}

export function useDataDrains(organizationId?: string) {
  return useQuery<ListedDataDrain[]>({
    queryKey: dataDrainKeys.list(organizationId),
    queryFn: ({ signal }) => fetchDataDrains(organizationId as string, signal),
    enabled: Boolean(organizationId),
    staleTime: DATA_DRAIN_LIST_STALE_TIME,
  })
}

export function useDataDrainRuns(organizationId?: string, drainId?: string, limit = 10) {
  return useQuery<DataDrainRun[]>({
    queryKey: dataDrainKeys.runsList(organizationId, drainId, limit),
    queryFn: ({ signal }) =>
      fetchDataDrainRuns(organizationId as string, drainId as string, limit, signal),
    enabled: Boolean(organizationId && drainId),
    staleTime: DATA_DRAIN_RUNS_STALE_TIME,
    placeholderData: keepPreviousData,
  })
}

interface CreateDataDrainParams {
  organizationId: string
  body: CreateDataDrainBody
}

export function useCreateDataDrain() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ organizationId, body }: CreateDataDrainParams) => {
      const { drain } = await requestJson(createDataDrainContract, {
        params: { id: organizationId },
        body,
      })
      logger.info('Created data drain', { drainId: drain.id, organizationId })
      return drain
    },
    // Seed the list so the caller can navigate straight to the new drain's detail
    // without that handoff depending on the invalidation refetch succeeding.
    onSuccess: (drain, variables) =>
      queryClient.setQueryData<ListedDataDrain[]>(
        dataDrainKeys.list(variables.organizationId),
        (prev) =>
          prev?.some((d) => d.id === drain.id)
            ? prev
            : [...(prev ?? []), { ...drain, failing: false }]
      ),
    onSettled: (_drain, _error, variables) =>
      queryClient.invalidateQueries({ queryKey: dataDrainKeys.list(variables.organizationId) }),
  })
}

interface UpdateDataDrainParams {
  organizationId: string
  drainId: string
  body: UpdateDataDrainBody
}

export function useUpdateDataDrain() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ organizationId, drainId, body }: UpdateDataDrainParams) => {
      const { drain } = await requestJson(updateDataDrainContract, {
        params: { id: organizationId, drainId },
        body,
      })
      logger.info('Updated data drain', { drainId, organizationId })
      return drain
    },
    onSettled: (_drain, _error, variables) =>
      queryClient.invalidateQueries({ queryKey: dataDrainKeys.list(variables.organizationId) }),
  })
}

interface DeleteDataDrainParams {
  organizationId: string
  drainId: string
}

export function useDeleteDataDrain() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ organizationId, drainId }: DeleteDataDrainParams) => {
      await requestJson(deleteDataDrainContract, {
        params: { id: organizationId, drainId },
      })
      logger.info('Deleted data drain', { drainId, organizationId })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.removeQueries({ queryKey: dataDrainKeys.runs(variables.drainId) })
      return queryClient.invalidateQueries({
        queryKey: dataDrainKeys.list(variables.organizationId),
      })
    },
  })
}

interface RunDataDrainParams {
  organizationId: string
  drainId: string
}

export function useRunDataDrainNow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ organizationId, drainId }: RunDataDrainParams) => {
      const data = await requestJson(runDataDrainContract, {
        params: { id: organizationId, drainId },
      })
      logger.info('Enqueued data drain run', { drainId, jobId: data.jobId })
      return data
    },
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: dataDrainKeys.runs(variables.drainId) }),
        queryClient.invalidateQueries({ queryKey: dataDrainKeys.list(variables.organizationId) }),
      ]),
  })
}

interface TestDataDrainParams {
  organizationId: string
  drainId: string
}

export function useTestDataDrain() {
  return useMutation({
    mutationFn: async ({ organizationId, drainId }: TestDataDrainParams) => {
      return await requestJson(testDataDrainContract, {
        params: { id: organizationId, drainId },
      })
    },
  })
}
