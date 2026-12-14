import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateRandomHex } from '@sim/utils/random'
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { WorkflowDeploymentInfo } from '@/hooks/queries/deployments'
import { deploymentKeys } from '@/hooks/queries/utils/deployment-keys'
import { fetchWorkflowEnvelope } from '@/hooks/queries/utils/fetch-workflow-envelope'
import { getQueryClient } from '@/hooks/queries/utils/get-query-client'
import { invalidateWorkflowLists } from '@/hooks/queries/utils/invalidate-workflow-lists'
import { workflowKeys } from '@/hooks/queries/utils/workflow-keys'
import { useOperationQueueStore } from '@/stores/operation-queue/store'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'
import type { Variable } from '@/stores/variables/types'
import type { HydrationState, WorkflowRegistry } from '@/stores/workflows/registry/types'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

const logger = createLogger('WorkflowRegistry')
const initialHydration: HydrationState = {
  phase: 'idle',
  workspaceId: null,
  workflowId: null,
  requestId: null,
  error: null,
}

const createRequestId = () => `${Date.now()}-${generateRandomHex(8)}`

const scopeResets = new Map<string, () => void>()

/**
 * Registers a reset for state that belongs to the registry's workspace scope, run
 * synchronously whenever {@link WorkflowRegistry.switchToWorkspace} changes it. Keyed by
 * the owning store, so a module that evaluates again replaces its reset.
 *
 * The canvas stores register themselves here when they load, rather than this store
 * importing them: the workspace shell reads this store on every route, and importing
 * the canvas stores would pull the whole block registry into each one. A store that
 * has not loaded holds nothing to reset.
 */
export function onWorkflowScopeReset(store: string, reset: () => void): void {
  scopeResets.set(store, reset)
}

export const useWorkflowRegistry = create<WorkflowRegistry>()(
  devtools(
    (set, get) => ({
      activeWorkflowId: null,
      error: null,
      hydration: initialHydration,
      clipboard: null,
      pendingSelection: null,

      switchToWorkspace: (workspaceId: string) => {
        logger.info(`Switching to workspace: ${workspaceId}`)

        for (const reset of scopeResets.values()) reset()
        // Workflow stores are fully reset and reloaded from the server in the new
        // workspace, so a previously tripped offline mode must not carry over.
        useOperationQueueStore.getState().clearError()
        void invalidateWorkflowLists(getQueryClient(), workspaceId)

        set({
          activeWorkflowId: null,
          error: null,
          hydration: {
            phase: 'idle',
            workspaceId,
            workflowId: null,
            requestId: null,
            error: null,
          },
        })
      },

      loadWorkflowState: async (workflowId: string) => {
        const workspaceId = get().hydration.workspaceId
        if (!workspaceId) {
          const message = `Cannot load workflow ${workflowId} without a workspace scope`
          logger.error(message)
          set({ error: message })
          throw new Error(message)
        }

        const requestId = createRequestId()

        set((state) => ({
          error: null,
          hydration: {
            phase: 'state-loading',
            workspaceId: workspaceId ?? state.hydration.workspaceId,
            workflowId,
            requestId,
            error: null,
          },
        }))

        try {
          /**
           * The canvas stores load with the canvas, never statically from here: this store is
           * read by the workspace shell on every route, and the canvas stores reach the whole
           * block registry. Fetched alongside the state, so they add no round trip.
           */
          const [workflowData, { useWorkflowStore }, { useSubBlockStore }, { useVariablesStore }] =
            await Promise.all([
              getQueryClient().fetchQuery({
                queryKey: workflowKeys.state(workflowId),
                queryFn: ({ signal }) => fetchWorkflowEnvelope(workflowId, signal),
                staleTime: 0,
              }),
              import('@/stores/workflows/workflow/store'),
              import('@/stores/workflows/subblock/store'),
              import('@/stores/variables/store'),
            ])

          const deployedAt = workflowData.deployedAt ? workflowData.deployedAt.toISOString() : null

          getQueryClient().setQueryData<WorkflowDeploymentInfo>(
            deploymentKeys.info(workflowId),
            (prev) => ({
              isDeployed: workflowData.isDeployed,
              deployedAt,
              apiKey: prev?.apiKey ?? null,
              needsRedeployment: prev?.needsRedeployment ?? false,
              isPublicApi: workflowData.isPublicApi,
              /**
               * Envelope hydration has no lifecycle data; keep the cached
               * attempt so in-flight status polling is not interrupted.
               */
              warnings: prev?.warnings,
              activeDeployment: prev?.activeDeployment ?? null,
              latestDeploymentAttempt: prev?.latestDeploymentAttempt ?? null,
            })
          )

          let workflowState: WorkflowState

          if (workflowData?.state) {
            const wireState = workflowData.state as Pick<
              WorkflowState,
              'blocks' | 'edges' | 'loops' | 'parallels'
            >
            workflowState = {
              currentWorkflowId: workflowId,
              blocks: wireState.blocks || {},
              edges: wireState.edges || [],
              loops: wireState.loops || {},
              parallels: wireState.parallels || {},
              lastSaved: Date.now(),
            }
          } else {
            workflowState = {
              currentWorkflowId: workflowId,
              blocks: {},
              edges: [],
              loops: {},
              parallels: {},
              lastSaved: Date.now(),
            }

            logger.info(
              `Workflow ${workflowId} has no state yet - will load from DB or show empty canvas`
            )
          }

          const currentHydration = get().hydration
          if (
            currentHydration.requestId !== requestId ||
            currentHydration.workflowId !== workflowId
          ) {
            logger.info('Discarding stale workflow hydration result', {
              workflowId,
              requestId,
            })
            return
          }

          useWorkflowStore.getState().replaceWorkflowState(workflowState)
          useSubBlockStore.getState().initializeFromWorkflow(workflowId, workflowState.blocks || {})

          const wireVariables = workflowData.variables
          if (wireVariables) {
            useVariablesStore.setState((state) => {
              const withoutWorkflow = Object.fromEntries(
                Object.entries(state.variables).filter(
                  (entry): entry is [string, Variable] => entry[1].workflowId !== workflowId
                )
              )
              return {
                variables: {
                  ...withoutWorkflow,
                  ...(wireVariables as Record<string, Variable>),
                },
              }
            })
          }

          window.dispatchEvent(
            new CustomEvent('active-workflow-changed', {
              detail: { workflowId },
            })
          )

          set((state) => ({
            activeWorkflowId: workflowId,
            error: null,
            hydration: {
              phase: 'ready',
              workspaceId: state.hydration.workspaceId,
              workflowId,
              requestId,
              error: null,
            },
          }))

          logger.info(`Switched to workflow ${workflowId}`)
        } catch (error) {
          const message = getErrorMessage(
            error,
            `Failed to load workflow ${workflowId}: Unknown error`
          )
          logger.error(message)

          const currentHydration = get().hydration
          if (
            currentHydration.requestId !== requestId ||
            currentHydration.workflowId !== workflowId
          ) {
            logger.info('Discarding stale workflow error', { workflowId, requestId })
            return
          }

          set((state) => ({
            error: message,
            hydration: {
              phase: 'error',
              workspaceId: state.hydration.workspaceId,
              workflowId,
              requestId: null,
              error: message,
            },
          }))
          throw error
        }
      },

      setActiveWorkflow: async (id: string) => {
        const requestedWorkspaceId = get().hydration.workspaceId
        const { useWorkflowStore } = await import('@/stores/workflows/workflow/store')
        const { activeWorkflowId, hydration } = get()

        if (hydration.workspaceId !== requestedWorkspaceId) {
          logger.info('Discarding stale workflow activation', { workflowId: id })
          return
        }

        const hasWorkflowData = Object.keys(useWorkflowStore.getState().blocks).length > 0

        const isFullyHydrated =
          activeWorkflowId === id &&
          hasWorkflowData &&
          hydration.phase === 'ready' &&
          hydration.workflowId === id

        if (isFullyHydrated) {
          logger.info(`Already active workflow ${id} with data loaded, skipping switch`)
          return
        }

        await get().loadWorkflowState(id)
      },

      markWorkflowCreating: (workflowId: string) => {
        set((state) => ({
          error: null,
          hydration: {
            phase: 'creating' as const,
            workspaceId: state.hydration.workspaceId,
            workflowId,
            requestId: null,
            error: null,
          },
        }))
        logger.info(`Marked workflow ${workflowId} as creating`)
      },

      markWorkflowCreated: (workflowId: string | null) => {
        const { hydration } = get()

        if (!workflowId) {
          if (hydration.phase === 'creating') {
            set((state) => ({
              hydration: {
                ...state.hydration,
                phase: 'idle' as const,
                workflowId: null,
                error: null,
              },
            }))
          }
          return
        }

        if (hydration.phase !== 'creating' || hydration.workflowId !== workflowId) {
          logger.info(
            `Ignoring markWorkflowCreated for ${workflowId} — hydration is ${hydration.phase}/${hydration.workflowId}`
          )
          return
        }

        logger.info(`Workflow ${workflowId} created, loading state`)
        get()
          .loadWorkflowState(workflowId)
          .catch((error) => {
            logger.error(`Failed to load newly created workflow ${workflowId}:`, error)
          })
      },

      hasClipboard: () => {
        const { clipboard } = get()
        return clipboard !== null && Object.keys(clipboard.blocks).length > 0
      },

      clearClipboard: () => {
        set({ clipboard: null })
      },

      setPendingSelection: (blockIds: string[]) => {
        set((state) => ({
          pendingSelection: [...(state.pendingSelection ?? []), ...blockIds],
        }))
      },

      clearPendingSelection: () => {
        set({ pendingSelection: null })
      },
    }),
    { name: 'workflow-registry' }
  )
)

registerUserDataReset('workflow-registry', () =>
  useWorkflowRegistry.setState({
    activeWorkflowId: null,
    error: null,
    hydration: {
      phase: 'idle',
      workspaceId: null,
      workflowId: null,
      requestId: null,
      error: null,
    },
    clipboard: null,
    pendingSelection: null,
  })
)
