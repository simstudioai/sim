import { createLogger } from '@sim/logger'
import { omit } from '@sim/utils/object'
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { stripWorkflowDiffMarkers, WorkflowDiffEngine } from '@/lib/workflows/diff'
import { enqueueReplaceWorkflowState } from '@/lib/workflows/operations/socket-operations'
import { validateWorkflowState } from '@/lib/workflows/sanitization/validation'
import { useWorkflowRegistry } from '../workflows/registry/store'
import { mergeSubblockState } from '../workflows/utils'
import { useWorkflowStore } from '../workflows/workflow/store'
import { deriveDiffFlags, type WorkflowDiffActions, type WorkflowDiffState } from './types'
import {
  applyWorkflowStateToStores,
  cloneWorkflowState,
  createBatchedUpdater,
  persistWorkflowStateToServer,
  WORKFLOW_DIFF_SETTLED_EVENT,
} from './utils'

const logger = createLogger('WorkflowDiffStore')
const diffEngine = new WorkflowDiffEngine()

/**
 * Canonical state patch that clears the diff overlay back to `none`: the
 * none-derived flags plus a wipe of all diff payload fields.
 */
const RESET_DIFF_STATE = {
  ...deriveDiffFlags('none'),
  baselineWorkflow: null,
  baselineWorkflowId: null,
  diffAnalysis: null,
  diffMetadata: null,
  diffError: null,
  _triggerMessageId: null,
} as const

function notifyDiffSettled(workflowId: string | null | undefined): void {
  if (!workflowId || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(WORKFLOW_DIFF_SETTLED_EVENT, { detail: { workflowId } }))
}

export const useWorkflowDiffStore = create<WorkflowDiffState & WorkflowDiffActions>()(
  devtools(
    (set, get) => {
      const batchedUpdate = createBatchedUpdater(set)

      return {
        ...deriveDiffFlags('none'),
        baselineWorkflow: null,
        baselineWorkflowId: null,
        diffAnalysis: null,
        diffMetadata: null,
        diffError: null,
        pendingExternalUpdates: {},
        remoteUpdateVersions: {},
        reconcilingWorkflows: {},
        reconciliationErrors: {},
        _triggerMessageId: null,
        _batchedStateUpdate: batchedUpdate,

        clearDiff: ({ restoreBaseline = true } = {}) => {
          const { baselineWorkflow, baselineWorkflowId } = get()
          const activeWorkflowId = useWorkflowRegistry.getState().activeWorkflowId

          if (
            restoreBaseline &&
            baselineWorkflow &&
            baselineWorkflowId &&
            baselineWorkflowId === activeWorkflowId
          ) {
            applyWorkflowStateToStores(baselineWorkflowId, baselineWorkflow)
          }

          diffEngine.clearDiff()

          set(RESET_DIFF_STATE)
          notifyDiffSettled(baselineWorkflowId ?? activeWorkflowId)
        },

        toggleDiffView: () => {
          const { status } = get()
          if (status === 'none') {
            logger.warn('Cannot toggle diff view without an active, ready diff')
            return
          }
          batchedUpdate(deriveDiffFlags(status === 'showing' ? 'staged' : 'showing'))
        },

        acceptChanges: async (options) => {
          const activeWorkflowId = useWorkflowRegistry.getState().activeWorkflowId
          if (!activeWorkflowId) {
            logger.error('No active workflow ID found when accepting diff')
            throw new Error('No active workflow found')
          }

          const workflowStore = useWorkflowStore.getState()
          const currentState = workflowStore.getWorkflowState()
          const mergedBlocks = mergeSubblockState(
            currentState.blocks,
            activeWorkflowId ?? undefined
          )
          const mergedState = {
            ...currentState,
            blocks: mergedBlocks,
          }
          const cleanState = stripWorkflowDiffMarkers(cloneWorkflowState(mergedState))
          const validation = validateWorkflowState(cleanState, { sanitize: true })

          if (!validation.valid) {
            const errorMessage = `Cannot apply changes: ${validation.errors.join('; ')}`
            logger.error(errorMessage)
            batchedUpdate({ diffError: errorMessage })
            throw new Error(errorMessage)
          }

          const stateToApply = {
            ...(validation.sanitizedState || cleanState),
            lastSaved: useWorkflowStore.getState().lastSaved,
          }

          // Capture state before accept for undo
          const beforeAccept = cloneWorkflowState(mergedState)
          const afterAccept = cloneWorkflowState(stateToApply)
          const diffAnalysisForUndo = get().diffAnalysis
          const baselineForUndo = get().baselineWorkflow

          // Clear diff state FIRST to prevent flash of colors
          // This must happen synchronously before applying the cleaned state
          set(RESET_DIFF_STATE)

          // Clear the diff engine
          diffEngine.clearDiff()

          // Now apply the cleaned state
          applyWorkflowStateToStores(activeWorkflowId, stateToApply)

          // Emit event for undo/redo recording (unless we're in an undo/redo operation)
          if (!options?.skipRecording) {
            window.dispatchEvent(
              new CustomEvent('record-diff-operation', {
                detail: {
                  type: 'accept-diff',
                  beforeAccept,
                  afterAccept,
                  diffAnalysis: diffAnalysisForUndo,
                  baselineSnapshot: baselineForUndo,
                },
              })
            )
          }

          notifyDiffSettled(activeWorkflowId)
        },

        rejectChanges: async (options) => {
          const { baselineWorkflow, baselineWorkflowId, diffAnalysis } = get()
          const activeWorkflowId = useWorkflowRegistry.getState().activeWorkflowId

          if (!baselineWorkflow || !baselineWorkflowId) {
            logger.warn('Reject called without baseline workflow')
            get().clearDiff({ restoreBaseline: false })
            return
          }

          if (!activeWorkflowId || activeWorkflowId !== baselineWorkflowId) {
            logger.warn('Reject called while viewing a different workflow', {
              activeWorkflowId,
              baselineWorkflowId,
            })
            get().clearDiff({ restoreBaseline: false })
            return
          }

          // Capture current state (with markers) before rejecting
          const workflowStore = useWorkflowStore.getState()
          const currentState = workflowStore.getWorkflowState()
          const mergedBlocks = mergeSubblockState(
            currentState.blocks,
            activeWorkflowId ?? undefined
          )
          const beforeReject = cloneWorkflowState({
            ...currentState,
            blocks: mergedBlocks,
          })

          get().setWorkflowReconciliationInProgress(baselineWorkflowId, true)

          // Clear diff state FIRST for instant UI feedback
          set(RESET_DIFF_STATE)

          // Clear the diff engine
          diffEngine.clearDiff()

          // Apply baseline state locally
          applyWorkflowStateToStores(baselineWorkflowId, baselineWorkflow)

          // Emit event for undo/redo recording synchronously
          if (!options?.skipRecording) {
            window.dispatchEvent(
              new CustomEvent('record-diff-operation', {
                detail: {
                  type: 'reject-diff',
                  beforeReject,
                  afterReject: baselineWorkflow,
                  diffAnalysis,
                  baselineSnapshot: baselineWorkflow,
                },
              })
            )
          }

          logger.info('Broadcasting reject to other users', {
            workflowId: activeWorkflowId,
            blockCount: Object.keys(baselineWorkflow.blocks).length,
          })

          enqueueReplaceWorkflowState({
            workflowId: activeWorkflowId,
            state: baselineWorkflow,
          }).catch((error) => {
            logger.error('Failed to broadcast reject to other users:', error)
          })

          const pendingGenerationBeforePersist =
            get().pendingExternalUpdates[baselineWorkflowId] ?? 0
          const persisted = await persistWorkflowStateToServer(baselineWorkflowId, baselineWorkflow)
          if (!persisted) {
            logger.error('Failed to persist baseline workflow state')
            if (
              (get().pendingExternalUpdates[baselineWorkflowId] ?? 0) <=
              pendingGenerationBeforePersist
            ) {
              get().clearExternalUpdatePending(baselineWorkflowId)
            }
            get().setWorkflowReconciliationInProgress(baselineWorkflowId, false)
            get().setWorkflowReconciliationError(
              baselineWorkflowId,
              'Failed to reject the changes. Refresh and try again.'
            )
            if (
              (get().pendingExternalUpdates[baselineWorkflowId] ?? 0) >
              pendingGenerationBeforePersist
            ) {
              notifyDiffSettled(baselineWorkflowId)
            }
            return
          }

          if (
            (get().pendingExternalUpdates[baselineWorkflowId] ?? 0) <=
            pendingGenerationBeforePersist
          ) {
            get().clearExternalUpdatePending(baselineWorkflowId)
          }
          get().setWorkflowReconciliationError(baselineWorkflowId, null)
          get().setWorkflowReconciliationInProgress(baselineWorkflowId, false)
          notifyDiffSettled(baselineWorkflowId)
        },

        reapplyDiffMarkers: () => {
          const { hasActiveDiff, isDiffReady, diffAnalysis } = get()
          if (!hasActiveDiff || !isDiffReady || !diffAnalysis) {
            return
          }

          const workflowStore = useWorkflowStore.getState()
          const currentBlocks = workflowStore.blocks

          // Check if any blocks need markers applied (checking the actual property, not just existence)
          const needsUpdate =
            diffAnalysis.new_blocks?.some((blockId) => {
              const block = currentBlocks[blockId]
              const blockDiffState = (block as { is_diff?: string } | undefined)?.is_diff
              return block && blockDiffState !== 'new'
            }) ||
            diffAnalysis.edited_blocks?.some((blockId) => {
              const block = currentBlocks[blockId]
              const blockDiffState = (block as { is_diff?: string } | undefined)?.is_diff
              return block && blockDiffState !== 'edited'
            })

          if (!needsUpdate) {
            return
          }

          const updatedBlocks: Record<string, any> = {}
          let hasChanges = false

          // Only clone blocks that need diff markers
          Object.entries(currentBlocks).forEach(([blockId, block]) => {
            const isNewBlock = diffAnalysis.new_blocks?.includes(blockId)
            const isEditedBlock = diffAnalysis.edited_blocks?.includes(blockId)
            const blockDiffState = (block as { is_diff?: string } | undefined)?.is_diff

            if (isNewBlock && blockDiffState !== 'new') {
              updatedBlocks[blockId] = { ...block, is_diff: 'new' }
              hasChanges = true
            } else if (isEditedBlock && blockDiffState !== 'edited') {
              updatedBlocks[blockId] = { ...block, is_diff: 'edited' }

              // Re-apply field_diffs if available
              if (diffAnalysis.field_diffs?.[blockId]) {
                updatedBlocks[blockId].field_diffs = diffAnalysis.field_diffs[blockId]

                // Clone subblocks and apply markers
                const fieldDiff = diffAnalysis.field_diffs[blockId]
                updatedBlocks[blockId].subBlocks = { ...block.subBlocks }

                fieldDiff.changed_fields.forEach((field) => {
                  if (updatedBlocks[blockId].subBlocks?.[field]) {
                    updatedBlocks[blockId].subBlocks[field] = {
                      ...updatedBlocks[blockId].subBlocks[field],
                      is_diff: 'changed',
                    }
                  }
                })
              }
              hasChanges = true
            } else {
              updatedBlocks[blockId] = block
            }
          })

          // Only update if we actually made changes
          if (hasChanges) {
            useWorkflowStore.setState({ blocks: updatedBlocks })
            logger.info('Re-applied diff markers to workflow blocks')
          }
        },

        markRemoteUpdateSeen: (workflowId) => {
          set((state) => ({
            remoteUpdateVersions: {
              ...state.remoteUpdateVersions,
              [workflowId]: (state.remoteUpdateVersions[workflowId] ?? 0) + 1,
            },
            reconciliationErrors: omit(state.reconciliationErrors, [workflowId]),
          }))
        },

        markExternalUpdatePending: (workflowId) => {
          const current = get()
          set({
            pendingExternalUpdates: {
              ...current.pendingExternalUpdates,
              [workflowId]: (current.pendingExternalUpdates[workflowId] ?? 0) + 1,
            },
            remoteUpdateVersions: {
              ...current.remoteUpdateVersions,
              [workflowId]: (current.remoteUpdateVersions[workflowId] ?? 0) + 1,
            },
            reconciliationErrors: omit(current.reconciliationErrors, [workflowId]),
          })
        },

        clearExternalUpdatePending: (workflowId) => {
          set((state) => {
            const { [workflowId]: _removed, ...pendingExternalUpdates } =
              state.pendingExternalUpdates
            return { pendingExternalUpdates }
          })
        },

        setWorkflowReconciliationInProgress: (workflowId, isReconciling) => {
          set((state) => {
            const { [workflowId]: _removed, ...reconcilingWorkflows } = state.reconcilingWorkflows
            return {
              reconcilingWorkflows: isReconciling
                ? { ...reconcilingWorkflows, [workflowId]: true }
                : reconcilingWorkflows,
            }
          })
        },

        setWorkflowReconciliationError: (workflowId, error) => {
          set((state) => {
            const { [workflowId]: _removed, ...reconciliationErrors } = state.reconciliationErrors
            return {
              reconciliationErrors: error
                ? { ...reconciliationErrors, [workflowId]: error }
                : reconciliationErrors,
            }
          })
        },
      }
    },
    { name: 'workflow-diff-store' }
  )
)
