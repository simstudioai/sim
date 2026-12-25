import type { Edge } from '@xyflow/react'
import type { BlockState, Loop, Parallel } from '@/stores/workflows/workflow/types'

interface ClipboardData {
  blocks: Record<string, BlockState>
  edges: Edge[]
  subBlockValues: Record<string, Record<string, unknown>>
  loops: Record<string, Loop>
  parallels: Record<string, Parallel>
  timestamp: number
}

export interface WorkflowMetadata {
  id: string
  name: string
  lastModified: Date
  createdAt: Date
  description?: string
  workspaceId?: string
  folderId?: string | null
  sortOrder: number
  archivedAt?: Date | null
  locked?: boolean
  forkSyncExcluded?: boolean
  isDeployed?: boolean
}

type HydrationPhase = 'idle' | 'creating' | 'state-loading' | 'ready' | 'error'

export interface HydrationState {
  phase: HydrationPhase
  workspaceId: string | null
  workflowId: string | null
  requestId: string | null
  /** Why the workflow didn't load, written for people (`getUserFacingErrorMessage`). */
  error: string | null
}

interface WorkflowRegistryState {
  activeWorkflowId: string | null
  error: string | null
  hydration: HydrationState
  clipboard: ClipboardData | null
  pendingSelection: string[] | null
}

interface WorkflowRegistryActions {
  setActiveWorkflow: (id: string) => Promise<void>
  loadWorkflowState: (workflowId: string) => Promise<void>
  switchToWorkspace: (id: string) => void
  markWorkflowCreating: (workflowId: string) => void
  markWorkflowCreated: (workflowId: string | null) => void
  hasClipboard: () => boolean
  clearClipboard: () => void
  setPendingSelection: (blockIds: string[]) => void
  clearPendingSelection: () => void
}

export type WorkflowRegistry = WorkflowRegistryState & WorkflowRegistryActions
