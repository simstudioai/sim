import { useCallback } from 'react'
import { createLogger } from '@sim/logger'
import type { QueryClient } from '@tanstack/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  activateDeploymentVersionContract,
  type ActivateDeploymentVersionResponse,
  type ChatDeploymentStatus,
  type ChatDetail,
  type DeploymentInfoResponse,
  type DeploymentVersionsResponse,
  deployWorkflowContract,
  type DeployWorkflowResponse,
  getChatDeploymentStatusContract,
  getChatDetailContract,
  getDeployedWorkflowStateContract,
  getDeploymentInfoContract,
  listDeploymentVersionsContract,
  undeployWorkflowContract,
  updateDeploymentVersionMetadataContract,
  type UpdateDeploymentVersionMetadataResponse,
  updatePublicApiContract,
} from '@/lib/api/contracts/deployments'
import { workflowKeys } from '@/hooks/queries/utils/workflow-keys'
import { webhookKeys } from '@/hooks/queries/webhooks'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

const logger = createLogger('DeploymentQueries')

export type { ChatDetail, DeploymentVersionsResponse }

const DEPLOYMENT_INFO_STALE_TIME = 30 * 1000
const DEPLOYMENT_STATUS_REFETCH_INTERVAL = 5 * 1000
const DEPLOYED_WORKFLOW_STATE_STALE_TIME = 30 * 1000
const DEPLOYMENT_VERSIONS_STALE_TIME = 30 * 1000
const CHAT_DEPLOYMENT_STATUS_STALE_TIME = 30 * 1000
const CHAT_DETAIL_STALE_TIME = 30 * 1000

/**
 * Query key factory for deployment-related queries
 */
export const deploymentKeys = {
  all: ['deployments'] as const,
  infos: () => [...deploymentKeys.all, 'info'] as const,
  info: (workflowId: string | null) => [...deploymentKeys.infos(), workflowId ?? ''] as const,
  deployedState: (workflowId: string | null) =>
    [...deploymentKeys.all, 'deployedState', workflowId ?? ''] as const,
  allVersions: () => [...deploymentKeys.all, 'versions'] as const,
  versions: (workflowId: string | null) =>
    [...deploymentKeys.allVersions(), workflowId ?? ''] as const,
  chatStatuses: () => [...deploymentKeys.all, 'chatStatus'] as const,
  chatStatus: (workflowId: string | null) =>
    [...deploymentKeys.chatStatuses(), workflowId ?? ''] as const,
  chatDetails: () => [...deploymentKeys.all, 'chatDetail'] as const,
  chatDetail: (chatId: string | null) => [...deploymentKeys.chatDetails(), chatId ?? ''] as const,
}

/**
 * Invalidates the core deployment queries (info, deployedState, versions) and the live trigger
 * webhooks for a workflow.
 * Used by mutation onSuccess callbacks and manual invalidation after chat deployments.
 */
export function invalidateDeploymentQueries(queryClient: QueryClient, workflowId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: deploymentKeys.info(workflowId) }),
    queryClient.invalidateQueries({ queryKey: deploymentKeys.deployedState(workflowId) }),
    queryClient.invalidateQueries({ queryKey: deploymentKeys.versions(workflowId) }),
    queryClient.invalidateQueries({ queryKey: deploymentKeys.chatStatus(workflowId) }),
    queryClient.invalidateQueries({ queryKey: webhookKeys.byWorkflow(workflowId) }),
  ])
}

async function refetchDeploymentBoundary(queryClient: QueryClient, workflowId: string) {
  await invalidateDeploymentQueries(queryClient, workflowId)
  await Promise.all([
    queryClient.refetchQueries({ queryKey: deploymentKeys.info(workflowId) }),
    queryClient.refetchQueries({ queryKey: deploymentKeys.deployedState(workflowId) }),
    queryClient.refetchQueries({ queryKey: workflowKeys.state(workflowId) }),
  ])
}

export type WorkflowDeploymentInfo = DeploymentInfoResponse & {
  deployedAt: string | null
  apiKey: string | null
  needsRedeployment: boolean
  isPublicApi: boolean
}

/**
 * Fetches deployment info for a workflow
 */
async function fetchDeploymentInfo(
  workflowId: string,
  signal?: AbortSignal
): Promise<WorkflowDeploymentInfo> {
  const data = await requestJson(getDeploymentInfoContract, {
    params: { id: workflowId },
    signal,
  })
  return {
    isDeployed: data.isDeployed ?? false,
    deployedAt: data.deployedAt ?? null,
    apiKey: data.apiKey ?? null,
    needsRedeployment: data.needsRedeployment ?? false,
    isPublicApi: data.isPublicApi ?? false,
    warnings: data.warnings,
    activeDeployment: data.activeDeployment ?? null,
    latestDeploymentAttempt: data.latestDeploymentAttempt ?? null,
  }
}

/**
 * Hook to fetch deployment info for a workflow.
 * Provides isDeployed status, deployedAt timestamp, apiKey info, and needsRedeployment flag.
 */
export function useDeploymentInfo(workflowId: string | null, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: deploymentKeys.info(workflowId),
    queryFn: ({ signal }) => fetchDeploymentInfo(workflowId!, signal),
    enabled: Boolean(workflowId) && (options?.enabled ?? true),
    staleTime: DEPLOYMENT_INFO_STALE_TIME,
    // rq-lint-allow: the outbox marks an attempt failed on its final preparation attempt
    refetchInterval: (query) => {
      const status = query.state.data?.latestDeploymentAttempt?.status
      return status === 'preparing' || status === 'activating'
        ? DEPLOYMENT_STATUS_REFETCH_INTERVAL
        : false
    },
    // rq-lint-allow: the workflow registry seeds this entry without needsRedeployment
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  })
}

/**
 * Fetches the deployed workflow state snapshot for a workflow
 */
async function fetchDeployedWorkflowState(
  workflowId: string,
  signal?: AbortSignal
): Promise<WorkflowState | null> {
  const data = await requestJson(getDeployedWorkflowStateContract, {
    params: { id: workflowId },
    signal,
  })
  return data.deployedState || null
}

/**
 * Hook to fetch the deployed workflow state snapshot.
 * Returns the full workflow state at the time of the last active deployment.
 */
export function useDeployedWorkflowState(
  workflowId: string | null,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: deploymentKeys.deployedState(workflowId),
    queryFn: ({ signal }) => fetchDeployedWorkflowState(workflowId!, signal),
    enabled: Boolean(workflowId) && (options?.enabled ?? true),
    staleTime: DEPLOYED_WORKFLOW_STATE_STALE_TIME,
  })
}

/**
 * Fetches all deployment versions for a workflow
 */
async function fetchDeploymentVersions(
  workflowId: string,
  signal?: AbortSignal
): Promise<DeploymentVersionsResponse> {
  const data = await requestJson(listDeploymentVersionsContract, {
    params: { id: workflowId },
    signal,
  })
  return {
    versions: Array.isArray(data.versions) ? data.versions : [],
  }
}

/**
 * Hook to fetch deployment versions for a workflow.
 * Returns a list of all deployment versions with their metadata. Polls while
 * any version has an in-flight deployment attempt so preparing/activating
 * labels resolve to their terminal state without a manual refresh.
 */
export function useDeploymentVersions(workflowId: string | null, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: deploymentKeys.versions(workflowId),
    queryFn: ({ signal }) => fetchDeploymentVersions(workflowId!, signal),
    enabled: Boolean(workflowId) && (options?.enabled ?? true),
    staleTime: DEPLOYMENT_VERSIONS_STALE_TIME,
    // rq-lint-allow: the outbox marks an attempt failed on its final preparation attempt
    refetchInterval: (query) => {
      const hasInFlightVersion = query.state.data?.versions.some(
        (version) =>
          version.latestOperationStatus === 'preparing' ||
          version.latestOperationStatus === 'activating'
      )
      return hasInFlightVersion ? DEPLOYMENT_STATUS_REFETCH_INTERVAL : false
    },
  })
}

/**
 * Fetches chat deployment status for a workflow
 */
async function fetchChatDeploymentStatus(
  workflowId: string,
  signal?: AbortSignal
): Promise<ChatDeploymentStatus> {
  return requestJson(getChatDeploymentStatusContract, {
    params: { id: workflowId },
    signal,
  })
}

/**
 * Hook to fetch chat deployment status for a workflow.
 * Returns whether a chat is deployed and basic deployment info.
 */
function useChatDeploymentStatus(workflowId: string | null, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: deploymentKeys.chatStatus(workflowId),
    queryFn: ({ signal }) => fetchChatDeploymentStatus(workflowId!, signal),
    enabled: Boolean(workflowId) && (options?.enabled ?? true),
    staleTime: CHAT_DEPLOYMENT_STATUS_STALE_TIME,
  })
}

/**
 * Fetches chat detail by chat ID
 */
async function fetchChatDetail(chatId: string, signal?: AbortSignal): Promise<ChatDetail> {
  return requestJson(getChatDetailContract, {
    params: { id: chatId },
    signal,
  })
}

/**
 * Hook to fetch chat detail by chat ID.
 * Returns full chat configuration including customizations and auth settings.
 */
function useChatDetail(chatId: string | null, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: deploymentKeys.chatDetail(chatId),
    queryFn: ({ signal }) => fetchChatDetail(chatId!, signal),
    enabled: Boolean(chatId) && (options?.enabled ?? true),
    staleTime: CHAT_DETAIL_STALE_TIME,
  })
}

/**
 * Combined hook to fetch chat deployment info for a workflow.
 * First fetches the chat status, then if deployed, fetches the chat detail.
 * Returns the combined result.
 */
export function useChatDeploymentInfo(workflowId: string | null, options?: { enabled?: boolean }) {
  const queryClient = useQueryClient()
  const statusQuery = useChatDeploymentStatus(workflowId, options)

  const chatId = statusQuery.data?.deployment?.id ?? null

  const detailQuery = useChatDetail(chatId, {
    enabled: Boolean(chatId) && statusQuery.isSuccess && (options?.enabled ?? true),
  })

  const refetch = useCallback(async () => {
    const statusResult = await statusQuery.refetch()
    const nextChatId = statusResult.data?.deployment?.id
    if (nextChatId) {
      await queryClient.fetchQuery({
        queryKey: deploymentKeys.chatDetail(nextChatId),
        queryFn: ({ signal }) => fetchChatDetail(nextChatId, signal),
        staleTime: CHAT_DETAIL_STALE_TIME,
      })
    }
  }, [queryClient, statusQuery.refetch])

  return {
    isLoading:
      statusQuery.isLoading || Boolean(statusQuery.data?.isDeployed && detailQuery.isLoading),
    isError: statusQuery.isError || detailQuery.isError,
    error: statusQuery.error ?? detailQuery.error,
    chatExists: statusQuery.data?.isDeployed ?? false,
    existingChat: detailQuery.data ?? null,
    refetch,
  }
}

/**
 * Variables for deploy workflow mutation
 */
interface DeployWorkflowVariables {
  workflowId: string
}

type DeployWorkflowResult = Omit<DeployWorkflowResponse, 'deployedAt' | 'apiKey'> & {
  deployedAt?: string
  apiKey?: string
}

/**
 * Mutation hook for deploying a workflow.
 * Invalidates deployment info and versions queries on success.
 */
export function useDeployWorkflow() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ workflowId }: DeployWorkflowVariables): Promise<DeployWorkflowResult> => {
      const data = await requestJson(deployWorkflowContract, {
        params: { id: workflowId },
      })
      return {
        isDeployed: data.isDeployed ?? false,
        deployedAt: data.deployedAt ?? undefined,
        apiKey: data.apiKey ?? undefined,
        warnings: data.warnings,
        activeDeployment: data.activeDeployment,
        latestDeploymentAttempt: data.latestDeploymentAttempt,
      }
    },
    onSettled: (_data, error, variables) => {
      if (error) {
        logger.error('Failed to deploy workflow', { error })
        return invalidateDeploymentQueries(queryClient, variables.workflowId)
      }
      logger.info('Workflow deployed successfully', { workflowId: variables.workflowId })
      return refetchDeploymentBoundary(queryClient, variables.workflowId)
    },
  })
}

/**
 * Variables for undeploy workflow mutation
 */
interface UndeployWorkflowVariables {
  workflowId: string
}

/**
 * Mutation hook for undeploying a workflow.
 * Invalidates deployment info and versions queries on success.
 */
export function useUndeployWorkflow() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ workflowId }: UndeployWorkflowVariables) => {
      return requestJson(undeployWorkflowContract, {
        params: { id: workflowId },
      })
    },
    onSettled: (_data, error, variables) => {
      if (error) {
        logger.error('Failed to undeploy workflow', { error })
      } else {
        logger.info('Workflow undeployed successfully', { workflowId: variables.workflowId })
      }
      return Promise.all([
        invalidateDeploymentQueries(queryClient, variables.workflowId),
        queryClient.invalidateQueries({
          queryKey: deploymentKeys.chatStatus(variables.workflowId),
        }),
      ])
    },
  })
}

/**
 * Variables for update deployment version mutation
 */
interface UpdateDeploymentVersionVariables {
  workflowId: string
  version: number
  name?: string
  description?: string | null
}

type UpdateDeploymentVersionResult = UpdateDeploymentVersionMetadataResponse

/**
 * Mutation hook for updating a deployment version's name or description.
 * Invalidates versions query on success.
 */
export function useUpdateDeploymentVersion() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      workflowId,
      version,
      name,
      description,
    }: UpdateDeploymentVersionVariables): Promise<UpdateDeploymentVersionResult> => {
      return requestJson(updateDeploymentVersionMetadataContract, {
        params: { id: workflowId, version },
        body: { name, description },
      })
    },
    onSettled: (_data, error, variables) => {
      if (!error) {
        logger.info('Deployment version updated', {
          workflowId: variables.workflowId,
          version: variables.version,
        })
      } else {
        logger.error('Failed to update deployment version', { error })
      }

      return queryClient.invalidateQueries({
        queryKey: deploymentKeys.versions(variables.workflowId),
      })
    },
  })
}

/**
 * Variables for activate version mutation
 */
interface ActivateVersionVariables {
  workflowId: string
  version: number
}

type ActivateVersionResult = ActivateDeploymentVersionResponse

/**
 * Mutation hook for activating (promoting) a specific deployment version.
 * Invalidates deployment info and versions queries on success.
 */
export function useActivateDeploymentVersion() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      workflowId,
      version,
    }: ActivateVersionVariables): Promise<ActivateVersionResult> => {
      return requestJson(activateDeploymentVersionContract, {
        params: { id: workflowId, version },
        body: { isActive: true },
      })
    },
    onSettled: (_data, error, variables) => {
      if (!error) {
        logger.info('Deployment version activated', {
          workflowId: variables.workflowId,
          version: variables.version,
        })
      } else {
        logger.error('Failed to activate deployment version', { error })
      }
      return invalidateDeploymentQueries(queryClient, variables.workflowId)
    },
  })
}

/**
 * Variables for updating public API access
 */
interface UpdatePublicApiVariables {
  workflowId: string
  isPublicApi: boolean
}

/**
 * Mutation hook for toggling a workflow's public API access.
 * Invalidates deployment info query on success.
 */
export function useUpdatePublicApi() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ workflowId, isPublicApi }: UpdatePublicApiVariables) => {
      return requestJson(updatePublicApiContract, {
        params: { id: workflowId },
        body: { isPublicApi },
      })
    },
    onSettled: (_data, error, variables) => {
      if (!error) {
        logger.info('Public API setting updated', {
          workflowId: variables.workflowId,
          isPublicApi: variables.isPublicApi,
        })
      } else {
        logger.error('Failed to update public API setting', { error })
      }

      return queryClient.invalidateQueries({
        queryKey: deploymentKeys.info(variables.workflowId),
      })
    },
  })
}
