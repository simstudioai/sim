import type { Edge } from '@xyflow/react'
import type { OutputFieldDefinition, SubBlockType } from './blocks'

export const SUBFLOW_TYPES = {
  LOOP: 'loop',
  PARALLEL: 'parallel',
} as const

export type SubflowType = (typeof SUBFLOW_TYPES)[keyof typeof SUBFLOW_TYPES]

/** Whether a block type is a subflow container (`loop` or `parallel`). */
export function isSubflowType(type: string): type is SubflowType {
  return type === SUBFLOW_TYPES.LOOP || type === SUBFLOW_TYPES.PARALLEL
}

export interface LoopConfig {
  nodes: string[]
  iterations: number
  loopType: 'for' | 'forEach' | 'while' | 'doWhile'
  forEachItems?: unknown[] | Record<string, unknown> | string
  whileCondition?: string
  doWhileCondition?: string
}

export interface ParallelConfig {
  nodes: string[]
  distribution?: unknown[] | Record<string, unknown> | string
  parallelType?: 'count' | 'collection'
  batchSize?: number
}

export interface Position {
  x: number
  y: number
}

export interface BlockData {
  parentId?: string
  extent?: 'parent'
  width?: number
  height?: number
  collection?: any
  count?: number
  loopType?: 'for' | 'forEach' | 'while' | 'doWhile'
  whileCondition?: string
  doWhileCondition?: string
  parallelType?: 'collection' | 'count'
  batchSize?: number
  type?: string
  canonicalModes?: Record<string, 'basic' | 'advanced'>
}

interface BlockLayoutState {
  measuredWidth?: number
  measuredHeight?: number
}

/**
 * Ceilings on one workflow's graph, shared by every write path that bounds it: the v2 graph
 * routes, workflows-as-code source and the realtime batch add.
 */
export const MAX_WORKFLOW_BLOCKS = 2_000
export const MAX_WORKFLOW_EDGES = 10_000

/**
 * Inclusive bounds for {@link BlockRetryConfig.maxTries}: a retrying block tries
 * at least twice, since one retry is the whole point, and at most five times.
 */
export const BLOCK_RETRY_MIN_TRIES = 2
export const BLOCK_RETRY_MAX_TRIES = 5
export const BLOCK_RETRY_DEFAULT_TRIES = 3

/** Inclusive bounds for {@link BlockRetryConfig.waitBetweenTriesMs}. */
export const BLOCK_RETRY_MIN_WAIT_MS = 0
export const BLOCK_RETRY_MAX_WAIT_MS = 5_000
export const BLOCK_RETRY_DEFAULT_WAIT_MS = 1_000

/**
 * Opt-in per-block retry, off unless the builder turns it on.
 *
 * Retrying is only safe when the operation is idempotent, which the platform
 * cannot determine on a block's behalf: re-running "post message" or "create
 * ticket" after an ambiguous transport failure duplicates a real side effect.
 * The decision therefore belongs to whoever wired the block.
 *
 * The numbers persist independently of {@link BlockRetryConfig.enabled} so that
 * switching retry off and back on restores what was configured rather than
 * silently resetting to the defaults.
 */
export interface BlockRetryConfig {
  /** Absent config and `false` mean the same thing: the block runs once. */
  enabled: boolean
  /** Total tries including the first, clamped to the bounds above. */
  maxTries: number
  /** Delay between tries, clamped to the bounds above. */
  waitBetweenTriesMs: number
}

/**
 * Whether two stored policies mean the same thing.
 *
 * Compared field by field rather than by serializing: `retry` round-trips
 * through Postgres `jsonb`, which does not preserve key order, so a structural
 * compare would report a spurious change.
 */
export function blockRetryEquals(
  a: BlockRetryConfig | undefined,
  b: BlockRetryConfig | undefined
): boolean {
  if (!a || !b) return !a && !b
  return (
    a.enabled === b.enabled &&
    a.maxTries === b.maxTries &&
    a.waitBetweenTriesMs === b.waitBetweenTriesMs
  )
}

/**
 * Pins a tries count into range, falling back to the default when the value is
 * missing or unusable. Exported so the editor clamps exactly as execution does.
 *
 * Nullish is checked before the numeric conversion: `Number(null)` and
 * `Number('')` are both `0`, so coercing first would read a field that was never
 * set as an explicit zero.
 */
export function normalizeBlockRetryTries(value: unknown): number {
  return normalizeBound(
    value,
    BLOCK_RETRY_MIN_TRIES,
    BLOCK_RETRY_MAX_TRIES,
    BLOCK_RETRY_DEFAULT_TRIES
  )
}

/** Pins a wait into range. See {@link normalizeBlockRetryTries}. */
export function normalizeBlockRetryWaitMs(value: unknown): number {
  return normalizeBound(
    value,
    BLOCK_RETRY_MIN_WAIT_MS,
    BLOCK_RETRY_MAX_WAIT_MS,
    BLOCK_RETRY_DEFAULT_WAIT_MS
  )
}

function normalizeBound(value: unknown, min: number, max: number, fallback: number): number {
  if (value == null) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

/**
 * Normalizes a stored or wire-supplied retry policy into one the executor can
 * act on, or `null` when the block must not retry.
 *
 * Clamps rather than rejects: every reader — executor, editor, copilot,
 * imported YAML — goes through here, so a value that reached the database before
 * a bound moved still resolves to something runnable instead of failing the
 * whole workflow at serialization time.
 */
export function resolveBlockRetryConfig(
  retry: Partial<BlockRetryConfig> | null | undefined
): BlockRetryConfig | null {
  if (!retry?.enabled) return null

  return {
    enabled: true,
    maxTries: normalizeBlockRetryTries(retry.maxTries),
    waitBetweenTriesMs: normalizeBlockRetryWaitMs(retry.waitBetweenTriesMs),
  }
}

export interface BlockState {
  id: string
  type: string
  name: string
  position: Position
  subBlocks: Record<string, SubBlockState>
  outputs: Record<string, OutputFieldDefinition>
  enabled: boolean
  horizontalHandles?: boolean
  /**
   * Whether this block exposes its error output. Drives the red error port;
   * the error row itself is always shown for blocks that support one. Off by
   * default.
   */
  errorEnabled?: boolean
  /**
   * Opt-in retry policy. Absent — the default for every block that predates the
   * setting — means the block runs exactly once, as it always has.
   */
  retry?: BlockRetryConfig
  height?: number
  advancedMode?: boolean
  triggerMode?: boolean
  data?: BlockData
  layout?: BlockLayoutState
  locked?: boolean
}

export interface WorkflowLockBlock {
  locked?: boolean | null
  data?: unknown
}

/**
 * Reads a workflow block's parent ID from runtime block data.
 */
function getWorkflowBlockParentId(block?: WorkflowLockBlock): string | undefined {
  const data = block?.data
  if (typeof data !== 'object' || data === null || !('parentId' in data)) return undefined

  const parentId = (data as Record<string, unknown>).parentId
  return typeof parentId === 'string' && parentId.length > 0 ? parentId : undefined
}

/**
 * The ids whose parent chain leads back to themselves. Each id is walked once: a walk stops at an
 * id an earlier walk finished, and the ids from where it meets its own path onward are the cycle.
 * Ids that only sit inside a cycle are not on it.
 */
export function findParentCycles(
  ids: Iterable<string>,
  parentOf: (id: string) => string | null | undefined
): Set<string> {
  const cyclic = new Set<string>()
  const finished = new Set<string>()
  for (const start of ids) {
    const path = new Set<string>()
    let current: string | null | undefined = start
    while (current != null && !finished.has(current)) {
      if (path.has(current)) {
        const ordered = [...path]
        for (const id of ordered.slice(ordered.indexOf(current))) cyclic.add(id)
        break
      }
      path.add(current)
      current = parentOf(current)
    }
    for (const id of path) finished.add(id)
  }
  return cyclic
}

/** The ids of `blocks` that are, through their `data.parentId` chain, inside themselves. */
export function findBlocksOnParentCycles(blocks: Record<string, WorkflowLockBlock>): Set<string> {
  return findParentCycles(Object.keys(blocks), (id) =>
    Object.hasOwn(blocks, id) ? getWorkflowBlockParentId(blocks[id]) : undefined
  )
}

/**
 * Moves every block that is inside itself to the top level; what those blocks hold stays in them.
 * Blocks are matched by their own `id`, the value persistence writes, not the record key. Returns
 * `blocks` itself when nothing had to move.
 */
export function detachParentCycles<B extends { id: string; data?: BlockData }>(
  blocks: Record<string, B>
): { blocks: Record<string, B>; detachedIds: string[] } {
  const parents = new Map(
    Object.values(blocks).map((block) => [block.id, getWorkflowBlockParentId(block)])
  )
  const cyclic = findParentCycles(parents.keys(), (id) => parents.get(id))
  if (cyclic.size === 0) return { blocks, detachedIds: [] }
  return {
    blocks: Object.fromEntries(
      Object.entries(blocks).map(([key, block]) => {
        if (!cyclic.has(block.id)) return [key, block]
        const { parentId: _parentId, extent: _extent, ...data } = block.data ?? {}
        return [key, { ...block, data }]
      })
    ),
    detachedIds: [...cyclic],
  }
}

/**
 * Checks whether any parent container in a block's ancestry is locked.
 */
export function isWorkflowBlockAncestorLocked(
  blockId: string,
  blocks: Record<string, WorkflowLockBlock>
): boolean {
  const visited = new Set<string>()
  let parentId = getWorkflowBlockParentId(blocks[blockId])

  while (parentId && !visited.has(parentId)) {
    visited.add(parentId)
    const parent = blocks[parentId]
    if (!parent) return false
    if (parent.locked) return true
    parentId = getWorkflowBlockParentId(parent)
  }

  return false
}

/**
 * Checks whether a block is locked directly or protected by a locked ancestor.
 */
export function isWorkflowBlockProtected(
  blockId: string,
  blocks: Record<string, WorkflowLockBlock>
): boolean {
  const block = blocks[blockId]
  if (!block) return false
  return Boolean(block.locked || isWorkflowBlockAncestorLocked(blockId, blocks))
}

interface WorkflowLockGraph<B, E> {
  blocks: Record<string, B>
  edges: E[]
}

/**
 * Merges a caller-supplied full-graph replacement into the stored graph without
 * letting it change anything the block lock protects.
 *
 * Locking is admin-only (`batch-toggle-locked`) while a full replace needs only
 * `write`, so the lock flag is never taken from `incoming`:
 * - a block protected in `stored` (locked, or inside a locked container) is kept
 *   exactly as stored, even when `incoming` changes or omits it, and so are the
 *   edges into it, matching the edge rules that refuse adding or removing them;
 * - a protected block whose unlocked ancestor `incoming` removes goes with that
 *   ancestor, as it does when the ancestor is deleted directly;
 * - every other block is written unlocked;
 * - an incoming block that would land inside a locked container is dropped,
 *   together with the edges that touch it.
 *
 * Blocks and edges are keyed by their own `id`, never the record key, because
 * that is the value persistence writes.
 */
export function preserveProtectedWorkflowBlocks<
  B extends WorkflowLockBlock & { id: string },
  E extends WorkflowEdgeEndpoints & { id: string },
>(
  stored: WorkflowLockGraph<B, E>,
  incoming: WorkflowLockGraph<B, E>
): WorkflowLockGraph<B, E> & { keptBlockIds: Set<string> } {
  const protectedBlockIds = new Set(
    Object.keys(stored.blocks).filter((id) => isWorkflowBlockProtected(id, stored.blocks))
  )

  const blocks: Record<string, B> = {}
  for (const block of Object.values(incoming.blocks)) {
    if (!protectedBlockIds.has(block.id)) blocks[block.id] = { ...block, locked: false }
  }

  const hasRemovedAncestor = (id: string) => {
    const visited = new Set<string>()
    let parentId = getWorkflowBlockParentId(stored.blocks[id])
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId)
      if (!protectedBlockIds.has(parentId) && !blocks[parentId]) return true
      parentId = getWorkflowBlockParentId(stored.blocks[parentId])
    }
    return false
  }
  const keptBlockIds = new Set([...protectedBlockIds].filter((id) => !hasRemovedAncestor(id)))
  for (const id of keptBlockIds) blocks[id] = stored.blocks[id]

  const removedBlockIds = new Set([
    ...[...protectedBlockIds].filter((id) => !keptBlockIds.has(id)),
    ...Object.keys(blocks).filter(
      (id) => !keptBlockIds.has(id) && isWorkflowBlockAncestorLocked(id, blocks)
    ),
  ])
  for (const id of removedBlockIds) delete blocks[id]

  const keptEdges = stored.edges.filter(
    (edge) => keptBlockIds.has(edge.target) && blocks[edge.source]
  )
  const keptEdgeIds = new Set(keptEdges.map((edge) => edge.id))
  const edges = [
    ...incoming.edges.filter(
      (edge) =>
        !keptEdgeIds.has(edge.id) &&
        !protectedBlockIds.has(edge.target) &&
        !removedBlockIds.has(edge.source) &&
        !removedBlockIds.has(edge.target)
    ),
    ...keptEdges,
  ]

  return { blocks, edges, keptBlockIds }
}

export interface WorkflowEdgeEndpoints {
  source: string
  target: string
}

/**
 * Checks whether adding an edge would create a cycle in the graph, via DFS
 * reachability from the proposed target back to the proposed source.
 *
 * Shared between the client store, the collaborative queueing layer, and the
 * realtime persistence layer so all three agree on the same cyclic edges —
 * an edge rejected by one must never be accepted (and persisted) by another.
 */
export function wouldCreateCycle(
  edges: WorkflowEdgeEndpoints[],
  sourceId: string,
  targetId: string
): boolean {
  if (sourceId === targetId) {
    return true
  }

  const adjacencyList = new Map<string, string[]>()
  for (const edge of edges) {
    if (!adjacencyList.has(edge.source)) {
      adjacencyList.set(edge.source, [])
    }
    adjacencyList.get(edge.source)!.push(edge.target)
  }

  const visited = new Set<string>()

  function canReachSource(currentNode: string): boolean {
    if (currentNode === sourceId) {
      return true
    }

    if (visited.has(currentNode)) {
      return false
    }

    visited.add(currentNode)

    const neighbors = adjacencyList.get(currentNode) || []
    for (const neighbor of neighbors) {
      if (canReachSource(neighbor)) {
        return true
      }
    }

    return false
  }

  return canReachSource(targetId)
}

/**
 * Filters a batch of candidate edges down to the ones that do not create a
 * cycle, evaluated incrementally so edges within the same batch that would
 * chain into a cycle are also rejected.
 */
export function filterAcyclicEdges<T extends WorkflowEdgeEndpoints>(
  edgesToAdd: T[],
  currentEdges: WorkflowEdgeEndpoints[]
): T[] {
  const workingEdges: WorkflowEdgeEndpoints[] = [...currentEdges]
  const acyclicEdges: T[] = []

  for (const edge of edgesToAdd) {
    if (wouldCreateCycle(workingEdges, edge.source, edge.target)) continue
    workingEdges.push(edge)
    acyclicEdges.push(edge)
  }

  return acyclicEdges
}

/** Edge endpoints that also identify the specific handle used on each side. */
export interface WorkflowEdgeHandles extends WorkflowEdgeEndpoints {
  sourceHandle?: string | null
  targetHandle?: string | null
}

const WORKFLOW_CARD_SIDES = ['top', 'right', 'bottom', 'left'] as const
export type WorkflowCardSide = (typeof WORKFLOW_CARD_SIDES)[number]

/** The two card sides a connection line can attach to. Purely visual. */
const WORKFLOW_CONNECTION_SIDES = ['left', 'right'] as const
export type WorkflowConnectionSide = (typeof WORKFLOW_CONNECTION_SIDES)[number]

/** The one output handle every non-branching block exposes. */
export const WORKFLOW_SOURCE_HANDLE_ID = 'source'
/** The one input handle every block that accepts a connection exposes. */
export const WORKFLOW_TARGET_HANDLE_ID = 'target'
/** The output handle a block's error branch leaves through. */
export const WORKFLOW_ERROR_HANDLE_ID = 'error'

/** Persisted output handles shared by container renderers and snapshot topology. */
export function getWorkflowSubflowHandleIds(kind: 'loop' | 'parallel'): {
  start: string
  end: string
} {
  return { start: `${kind}-start-source`, end: `${kind}-end-source` }
}

/** The block kinds whose output handles are one per branch row. */
export type WorkflowBranchKind = 'condition' | 'router'

/** The persisted output handle of one branch row: `condition-<rowId>` / `router-<rowId>`. */
export function getWorkflowBranchHandleId(kind: WorkflowBranchKind, rowId: string): string {
  return `${kind}-${rowId}`
}

/** The row id a branch handle names, or `null` when `handle` is not a `kind` branch handle. */
export function getWorkflowBranchHandleRowId(
  kind: WorkflowBranchKind,
  handle: string
): string | null {
  const prefix = `${kind}-`
  return handle.startsWith(prefix) ? handle.slice(prefix.length) : null
}

/** A persisted source handle, decoded by the port it leaves through. */
type WorkflowSourceHandle =
  | { kind: 'out' }
  | { kind: 'error' }
  | { kind: 'subflowStart' }
  | { kind: 'subflowEnd' }
  | { kind: 'branch'; rowId: string; handle: string }
  | { kind: 'raw'; handle: string }

/**
 * Decodes a normalized source handle ({@link normalizeWorkflowEdgeSourceHandle}). A subflow port
 * needs a container source and a branch port a `branchKind`; anything else is `raw`.
 */
export function parseWorkflowSourceHandle(
  handle: string | null,
  sourceType: string | undefined,
  branchKind: WorkflowBranchKind | undefined
): WorkflowSourceHandle {
  if (handle === null || handle === WORKFLOW_SOURCE_HANDLE_ID) return { kind: 'out' }
  if (handle === WORKFLOW_ERROR_HANDLE_ID) return { kind: 'error' }
  if (sourceType !== undefined && isSubflowType(sourceType)) {
    const { start, end } = getWorkflowSubflowHandleIds(sourceType)
    if (handle === start) return { kind: 'subflowStart' }
    if (handle === end) return { kind: 'subflowEnd' }
  }
  const rowId = branchKind ? getWorkflowBranchHandleRowId(branchKind, handle) : null
  return rowId === null ? { kind: 'raw', handle } : { kind: 'branch', rowId, handle }
}

/**
 * Side-anchored handle ids (`source-right`, `target-left`, …) briefly existed
 * as a second vocabulary for the ports these two ids already name. They are
 * recognized here so any edge persisted with one heals back to the canonical
 * id on read and on write; nothing mints them any more.
 */
const SIDE_ANCHORED_SOURCE_HANDLE_IDS = new Set<string>(
  WORKFLOW_CARD_SIDES.map((side) => `source-${side}`)
)
const SIDE_ANCHORED_TARGET_HANDLE_IDS = new Set<string>(
  WORKFLOW_CARD_SIDES.map((side) => `target-${side}`)
)

/**
 * Returns the canonical persisted source handle used for edge identity.
 *
 * Falsy-coalesce (not nullish-coalesce): persistence normalizes a missing
 * handle to `null` via `edge.sourceHandle || null` (see
 * apps/realtime/src/database/operations.ts), which also maps `''` to `null`.
 * Comparing with `??` would treat `''` and `null` as distinct handles
 * pre-insert while both are written as the same `null` value, letting a
 * `sourceHandle: ''` edge slip past the duplicate check.
 */
export function normalizeWorkflowEdgeSourceHandle(
  handle: string | null | undefined
): string | null {
  const canonical = handle || null
  if (canonical !== null && SIDE_ANCHORED_SOURCE_HANDLE_IDS.has(canonical)) {
    return WORKFLOW_SOURCE_HANDLE_ID
  }
  return canonical
}

/** Returns the canonical persisted target handle used for edge identity. */
export function normalizeWorkflowEdgeTargetHandle(
  handle: string | null | undefined
): string | null {
  const canonical = handle || null
  if (canonical !== null && SIDE_ANCHORED_TARGET_HANDLE_IDS.has(canonical)) {
    return WORKFLOW_TARGET_HANDLE_ID
  }
  return canonical
}

/**
 * Collects the ids of blocks an error edge leaves, canonicalizing handles first
 * so the set is the same however the edge list was loaded.
 */
export function collectErrorSourceBlockIds(
  edges: readonly WorkflowEdgeHandles[] | null | undefined
): Set<string> {
  const sources = new Set<string>()
  for (const edge of edges || []) {
    if (normalizeWorkflowEdgeSourceHandle(edge.sourceHandle) === WORKFLOW_ERROR_HANDLE_ID) {
      sources.add(edge.source)
    }
  }
  return sources
}

/**
 * Whether a block's error output is on, read from the edges as well as the flag.
 *
 * An error edge means the port is live whatever the flag says: `setBlockErrorEnabled`
 * leaves existing error edges in place, and both block renderers draw the port on
 * `errorEnabled || hasErrorConnection`, so a block can sit at `errorEnabled: false`
 * with a connected error edge indefinitely. The executor never reads the flag at
 * all — the edge alone decides routing — so the two spellings are one state.
 *
 * Every reader that compares or materializes a block must apply this rule rather
 * than the flag alone. Applying it on one side only is what pinned a workflow to
 * "needs redeploy" with nothing to deploy: change detection read a backfilled
 * `true` against a live `false`, and redeploying snapshotted the live `false` that
 * the next read backfilled straight back to `true`.
 */
export function resolveEffectiveErrorEnabled(
  block: Pick<BlockState, 'errorEnabled'>,
  blockId: string,
  errorSourceBlockIds: ReadonlySet<string>
): boolean {
  return Boolean(block.errorEnabled) || errorSourceBlockIds.has(blockId)
}

/**
 * Canonicalizes a whole edge list, for the readers that bypass
 * `loadWorkflowFromNormalizedTables` — deployment-version blobs, run
 * snapshots, and row-level copies. React Flow silently drops an edge whose
 * handle id matches no mounted handle, and change detection counts one as
 * both added and removed, so an un-healed list is invisible in the UI rather
 * than loud.
 *
 * Returns the original array when nothing needed changing, so callers can keep
 * memoizing on identity.
 */
export function normalizeWorkflowEdgeHandles<T extends WorkflowEdgeHandles>(
  edges: readonly T[] | null | undefined
): T[] {
  if (!edges?.length) return []

  let changed = false
  const normalized = edges.map((edge) => {
    const sourceHandle = normalizeWorkflowEdgeSourceHandle(edge.sourceHandle)
    const targetHandle = normalizeWorkflowEdgeTargetHandle(edge.targetHandle)
    if (sourceHandle === edge.sourceHandle && targetHandle === edge.targetHandle) return edge
    changed = true
    return { ...edge, sourceHandle, targetHandle }
  })

  return changed ? normalized : (edges as T[])
}

function isDuplicateWorkflowEdge(
  edge: WorkflowEdgeHandles,
  existing: WorkflowEdgeHandles
): boolean {
  return (
    edge.source === existing.source &&
    normalizeWorkflowEdgeSourceHandle(edge.sourceHandle) ===
      normalizeWorkflowEdgeSourceHandle(existing.sourceHandle) &&
    edge.target === existing.target &&
    normalizeWorkflowEdgeTargetHandle(edge.targetHandle) ===
      normalizeWorkflowEdgeTargetHandle(existing.targetHandle)
  )
}

/**
 * Filters a batch of candidate edges down to the ones that are not
 * self-loops and do not duplicate an edge already present (same source,
 * target, and handles), evaluated incrementally so two duplicate edges
 * within the same batch are also caught (only the first survives). Shared
 * between the client store, the collaborative queueing layer, and the
 * realtime persistence layer.
 */
export function filterUniqueWorkflowEdges<T extends WorkflowEdgeHandles>(
  edgesToAdd: T[],
  currentEdges: WorkflowEdgeHandles[]
): T[] {
  const workingEdges: WorkflowEdgeHandles[] = [...currentEdges]
  const uniqueEdges: T[] = []

  for (const edge of edgesToAdd) {
    if (edge.source === edge.target) continue
    if (workingEdges.some((existing) => isDuplicateWorkflowEdge(edge, existing))) continue
    workingEdges.push(edge)
    uniqueEdges.push(edge)
  }

  return uniqueEdges
}

const WORKFLOW_CONTAINER_BLOCK_TYPES = new Set(['loop', 'parallel'])
const WORKFLOW_ANNOTATION_ONLY_BLOCK_TYPE = 'note'
/** Legacy trigger block type — see TRIGGER_TYPES.STARTER in apps/sim/lib/workflows/triggers/triggers.ts. */
const LEGACY_STARTER_BLOCK_TYPE = 'starter'

export interface WorkflowEdgeScopeBlock extends WorkflowLockBlock {
  type?: string
}

/**
 * Checks whether an edge crosses loop/parallel scope boundaries — an edge is
 * only valid within the same container, or between a container and its
 * direct parent/child.
 */
export function getWorkflowEdgeScopeDropReason(
  edge: WorkflowEdgeEndpoints,
  blocks: Record<string, WorkflowEdgeScopeBlock>
): string | null {
  const sourceBlock = blocks[edge.source]
  const targetBlock = blocks[edge.target]

  if (!sourceBlock || !targetBlock) {
    return 'edge references a missing block'
  }

  const sourceParent = getWorkflowBlockParentId(sourceBlock) ?? null
  const targetParent = getWorkflowBlockParentId(targetBlock) ?? null

  if (sourceParent === targetParent) {
    return null
  }

  if (targetParent === edge.source && WORKFLOW_CONTAINER_BLOCK_TYPES.has(sourceBlock.type ?? '')) {
    return null
  }

  if (sourceParent === edge.target && WORKFLOW_CONTAINER_BLOCK_TYPES.has(targetBlock.type ?? '')) {
    return null
  }

  return `blocks are in different scopes (${sourceParent ?? 'root'} -> ${targetParent ?? 'root'})`
}

/** Why every save drops a stored edge; `scope` is an edge crossing a loop's or parallel's boundary. */
export type WorkflowEdgeDropKind = 'missing_block' | 'annotation_only' | 'trigger_target' | 'scope'

/**
 * The rule every save applies to a stored edge, in order: an edge to or from a missing block, to
 * or from a note, into a trigger, or across loop or parallel scopes is dropped. `isTriggerTarget`
 * decides the trigger rule, since a block's `triggers` category lives in the block registry (see
 * {@link isKnownWorkflowTriggerBlock}). Returns `null` for an edge a save keeps.
 */
export function getWorkflowEdgeDropKind<B extends WorkflowEdgeScopeBlock>(
  edge: WorkflowEdgeEndpoints,
  blocks: Record<string, B>,
  isTriggerTarget: (block: B) => boolean
): WorkflowEdgeDropKind | null {
  const source = blocks[edge.source]
  const target = blocks[edge.target]
  if (!source || !target) return 'missing_block'
  if (
    isWorkflowAnnotationOnlyBlockType(source.type) ||
    isWorkflowAnnotationOnlyBlockType(target.type)
  ) {
    return 'annotation_only'
  }
  if (isTriggerTarget(target)) return 'trigger_target'
  return getWorkflowEdgeScopeDropReason(edge, blocks) === null ? null : 'scope'
}

/** True when a block's type is the annotation-only "note" block, which cannot participate in edges. */
export function isWorkflowAnnotationOnlyBlockType(blockType: string | undefined): boolean {
  return blockType === WORKFLOW_ANNOTATION_ONLY_BLOCK_TYPE
}

export interface WorkflowTriggerCapableBlock {
  type?: string
  triggerMode?: boolean
}

/**
 * Portable subset of trigger-block detection: an explicit `triggerMode`
 * toggle, or the legacy starter block type. Does NOT cover blocks whose
 * trigger status comes from the block registry's `category: 'triggers'`
 * field (most modern trigger blocks) — that classification only exists in
 * the client's block registry (apps/sim/blocks), which apps/realtime is
 * architecturally forbidden from importing (see
 * scripts/check-monorepo-boundaries.ts). Persisting a redundant "isTrigger"
 * flag on the block row to cover that case would itself be a driftable
 * duplicate, so that case remains client-enforced only; see
 * TriggerUtils.isTriggerBlock in apps/sim/lib/workflows/triggers/triggers.ts
 * for the full (client-only) check.
 */
export function isKnownWorkflowTriggerBlock(block: WorkflowTriggerCapableBlock): boolean {
  return block.triggerMode === true || block.type === LEGACY_STARTER_BLOCK_TYPE
}

/** The Response block's type: a run that reaches one returns its output. */
export const RESPONSE_BLOCK_TYPE = 'response'

/** Whether a stored condition title names the else branch, as the executor finds it. */
export function isElseConditionTitle(title: unknown): boolean {
  return typeof title === 'string' && title.trim().toLowerCase() === 'else'
}

/** One block as {@link alwaysEndsAtResponse} reads it. */
export interface ResponseGraphBlock {
  type: string
  enabled: boolean
  /** The enclosing loop or parallel, or `null` at the root. */
  parentId: string | null
  /**
   * Set on a condition or router block: the branches a run always takes one of, empty when a run
   * can take none (a condition without an else branch, or branches never saved). A condition's
   * end at its first else row: the rows after it never run.
   */
  branches?: readonly string[]
}

/**
 * One edge as {@link alwaysEndsAtResponse} reads it, by the port it leaves through: `out`,
 * `subflowEnd`, `branch:<branch>` for a condition or router branch, or any other port.
 */
export interface ResponseGraphEdge {
  source: string
  target: string
  port: string
}

/** Whether the graph of `successors` (with each target's incoming count in `pending`) has a cycle. */
function hasCycle(successors: Map<string, string[]>, pending: Map<string, number>): boolean {
  const ready = [...successors.keys()].filter((id) => !pending.has(id))
  let visited = 0
  for (let id = ready.pop(); id !== undefined; id = ready.pop()) {
    visited += 1
    for (const next of successors.get(id) ?? []) {
      const left = (pending.get(next) ?? 0) - 1
      pending.set(next, left)
      if (left === 0) ready.push(next)
    }
  }
  const nodes = new Set([...successors.keys(), ...pending.keys()])
  return visited < nodes.size
}

/**
 * Whether every run of a workflow ends at an enabled Response block at its root, so a caller's
 * `result` is always that block's output (`{ data, status, headers }`) rather than the output of
 * whichever block the run ended at. True when there is a root Response and every other root block
 * that runs always goes on to one that runs (its out edge, a container's end edge, or an edge from
 * every branch it always takes one of), and the root graph is acyclic: every run then ends at a
 * Response. A root cycle never runs (its blocks wait on each other), so it makes this false.
 */
export function alwaysEndsAtResponse(
  blocks: Readonly<Record<string, ResponseGraphBlock>>,
  edges: readonly ResponseGraphEdge[]
): boolean {
  const runs = (id: string) => {
    const block = Object.hasOwn(blocks, id) ? blocks[id] : undefined
    return block?.enabled === true && !isWorkflowAnnotationOnlyBlockType(block.type)
  }
  const isRoot = (id: string) => blocks[id]?.parentId === null
  const portsBySource = new Map<string, Set<string>>()
  const successors = new Map<string, string[]>()
  const pending = new Map<string, number>()
  for (const edge of edges) {
    if (!runs(edge.source) || !runs(edge.target)) continue
    const ports = portsBySource.get(edge.source) ?? new Set<string>()
    ports.add(edge.port)
    portsBySource.set(edge.source, ports)
    if (!isRoot(edge.source) || !isRoot(edge.target)) continue
    const next = successors.get(edge.source) ?? []
    next.push(edge.target)
    successors.set(edge.source, next)
    pending.set(edge.target, (pending.get(edge.target) ?? 0) + 1)
  }
  if (hasCycle(successors, pending)) return false
  let responds = false
  for (const [id, block] of Object.entries(blocks)) {
    if (!runs(id) || block.parentId !== null) continue
    if (block.type === RESPONSE_BLOCK_TYPE) {
      responds = true
      continue
    }
    const ports = portsBySource.get(id)
    if (block.branches !== undefined) {
      const { branches } = block
      if (branches.length === 0 || !branches.every((branch) => ports?.has(`branch:${branch}`))) {
        return false
      }
    } else if (!ports?.has(isSubflowType(block.type) ? 'subflowEnd' : 'out')) {
      return false
    }
  }
  return responds
}

/**
 * Names reserved for reference-path prefixes (`<loop.index>`, `<parallel.currentItem>`,
 * `<variable.x>`) — a block cannot take one of these as its (normalized) name.
 */
export const RESERVED_WORKFLOW_BLOCK_NAMES = ['loop', 'parallel', 'variable'] as const

/** Whether a normalized name is one of {@link RESERVED_WORKFLOW_BLOCK_NAMES}. */
export function isReservedWorkflowBlockName(name: string): boolean {
  return (RESERVED_WORKFLOW_BLOCK_NAMES as readonly string[]).includes(name)
}

/**
 * Normalizes a block name into its reference-safe form: lowercased, whitespace
 * stripped, dots stripped. Dots are stripped because `.` is the reference path
 * delimiter — a name like "Trigger.dev 1" must normalize to "triggerdev1" so
 * the reference `<triggerdev1.output>` parses unambiguously.
 */
export function normalizeWorkflowBlockName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '').replace(/\./g, '')
}

export interface WorkflowBlockNameConflict {
  reason: 'empty' | 'reserved' | 'duplicate'
  conflictingBlockId?: string
}

/**
 * Checks whether renaming `blockId` to `name` would produce an empty name, a
 * reserved name, or collide with another block's normalized name. Block names
 * are used as `<blockName.field>` reference identifiers, so two blocks landing
 * on the same normalized name makes reference resolution ambiguous — shared
 * between the client store and the realtime persistence layer so both agree
 * on the same conflicts.
 */
export function getWorkflowBlockNameConflict(
  blockId: string,
  name: string,
  siblingNamesById: Record<string, string>
): WorkflowBlockNameConflict | null {
  const normalized = normalizeWorkflowBlockName(name)
  if (!normalized) return { reason: 'empty' }

  const conflict = Object.entries(siblingNamesById).find(
    ([id, siblingName]) => id !== blockId && normalizeWorkflowBlockName(siblingName) === normalized
  )
  if (conflict) return { reason: 'duplicate', conflictingBlockId: conflict[0] }

  if (isReservedWorkflowBlockName(normalized)) {
    return { reason: 'reserved' }
  }

  return null
}

export interface SubBlockState {
  id: string
  type: SubBlockType
  value: string | number | string[][] | null
}

export interface Loop {
  id: string
  nodes: string[]
  iterations: number
  loopType: 'for' | 'forEach' | 'while' | 'doWhile'
  forEachItems?: any[] | Record<string, any> | string
  whileCondition?: string
  doWhileCondition?: string
  enabled: boolean
  locked?: boolean
}

export interface Parallel {
  id: string
  nodes: string[]
  distribution?: any[] | Record<string, any> | string
  count?: number
  parallelType?: 'count' | 'collection'
  batchSize?: number
  enabled: boolean
  locked?: boolean
}

/** Every workflow variable type, in the order the editor lists them. */
export const VARIABLE_TYPES = ['string', 'number', 'boolean', 'object', 'array', 'plain'] as const

/** A workflow variable's type. */
export type VariableType = (typeof VARIABLE_TYPES)[number]

/** Whether `type` names a workflow variable type. */
export function isVariableType(type: string): type is VariableType {
  return (VARIABLE_TYPES as readonly string[]).includes(type)
}

export interface Variable {
  id: string
  name: string
  type: VariableType
  value: unknown
}

export interface DragStartPosition {
  id: string
  x: number
  y: number
  parentId?: string | null
}

export interface WorkflowState {
  currentWorkflowId?: string | null
  blocks: Record<string, BlockState>
  edges: Edge[]
  lastSaved?: number
  loops: Record<string, Loop>
  parallels: Record<string, Parallel>
  lastUpdate?: number
  metadata?: {
    name?: string
    description?: string
    exportedAt?: string
  }
  variables?: Record<string, Variable>
  dragStartPosition?: DragStartPosition | null
}
