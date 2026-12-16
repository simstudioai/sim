import type { useVariablesStore } from '@/stores/variables/store'
import type { useSubBlockStore } from '@/stores/workflows/subblock/store'
import type { syncLocalDraftFromServer } from '@/stores/workflows/sync-local-draft'
import type { useWorkflowStore } from '@/stores/workflows/workflow/store'

/** The workflow editor's canvas stores, which load every block and trigger. */
interface CanvasStores {
  workflow: typeof useWorkflowStore
  subBlock: typeof useSubBlockStore
  variables: typeof useVariablesStore
  syncLocalDraftFromServer: typeof syncLocalDraftFromServer
}

let connected: CanvasStores | null = null

/**
 * Hands the canvas stores to the modules every workspace page loads: the workflow registry, the
 * realtime socket and the chat's workflow runs. They never import the stores, which would bundle
 * the block and trigger registries into each page; the workflow editor connects them before it
 * renders, and stays connected once loaded.
 */
export function connectCanvasStores(stores: CanvasStores): void {
  connected = stores
}

/** The canvas stores, or `null` on a page where the workflow editor has not loaded. */
export function getCanvasStores(): CanvasStores | null {
  return connected
}

/** The canvas stores, for code that runs only in a workflow room: only the editor joins one. */
export function requireCanvasStores(): CanvasStores {
  if (!connected) throw new Error('A workflow room joined before the editor connected its stores')
  return connected
}
