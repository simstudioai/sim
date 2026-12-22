import type { ForkSyncBlocker } from '@/lib/api/contracts/workspace-fork'
import type { Workspace } from '@/lib/api/contracts/workspaces'
import type { ForkReference, ForkRemapKind } from '@/lib/workflows/references/remap-references'
import type { WorkspaceOperationReport } from '@/lib/workspaces/operations/receipts'

/**
 * A public trigger URL a sync stops serving in the target.
 *
 * Only URLs that genuinely go away are reported: one an arriving trigger adopts keeps serving the
 * same path, so it is not a change. Whatever calls this path externally - a Slack Request URL, a
 * provider subscription - stops being called and has to be repointed by hand.
 */
export interface ForkTriggerUrlChange {
  workflowName: string
  path: string
}

export interface CreateForkResult {
  operation?: WorkspaceOperationReport
  replayed?: boolean
  /** Full child workspace row so callers can merge it into the workspace-list cache. */
  workspace: Workspace
  workflowsCopied: number
}

export interface PromoteForkResult {
  operation?: WorkspaceOperationReport
  replayed?: boolean
  promoteRunId: string
  updated: number
  created: number
  archived: number
  redeployed: number
  /**
   * Targets whose state was written but whose post-transaction deploy failed. The
   * draft holds the synced state; the active deployment still runs the prior version
   * until a redeploy. Surfaced (rather than swallowed) so the caller can warn.
   */
  deployFailed: number
  /**
   * Deploys that succeeded but left something pending - a cutover still activating, a side
   * effect still queued - as `<workflow> — <warning>`. The target is not yet running what the
   * sync wrote, so the sync's Activity row must not read as clean.
   */
  deployWarnings: string[]
  unmappedRequired: Array<Pick<ForkReference, 'kind' | 'sourceId' | 'required' | 'blockName'>>
  /**
   * References the sync would have cleared in the target, so it was blocked without writing
   * (`blocked: 'cleared-refs'`). The authoritative in-tx re-check of the diff's would-clear
   * preview: normally the client blocks first, so a non-empty list means the state changed
   * between preview and Sync.
   */
  blockers: ForkSyncBlocker[]
  blocked: 'unmapped' | 'cleared-refs' | null
  /** Names of the workflows the sync changed, by action, for the activity report. */
  updatedNames: string[]
  createdNames: string[]
  archivedNames: string[]
  /**
   * Workflows whose required dependent fields a parent change cleared - the target
   * must re-pick them. These were written but intentionally NOT redeployed (the prior
   * version keeps running), so the sync never deploys a broken workflow.
   */
  needsConfiguration: Array<{ workflowName: string; blocks: string[] }>
  /**
   * Workflows whose OPTIONAL dependent fields a parent change cleared (e.g. a trigger
   * label filter). Redeployed as-is, but surfaced so a cleared filter that would broaden
   * behavior is never silent.
   */
  clearedOptional: Array<{ workflowName: string; blocks: string[] }>
  /**
   * Source-deleted references the user acknowledged dropping that this sync actually cleared in
   * the target. Only entries whose source was verified gone in-transaction appear here.
   */
  droppedReferences: Array<{ kind: ForkRemapKind; sourceId: string }>
  /**
   * Public trigger URLs this sync stopped serving in the target - a URL that retired with no
   * arriving trigger adopting it. Whatever calls it externally has to be repointed.
   */
  triggerUrlChanges: ForkTriggerUrlChange[]
}
