import { isDeepStrictEqual } from 'node:util'
import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import * as schema from '@sim/db'
import {
  instrumentPoolClient,
  resolveDbUrl,
  workflow,
  workflowBlocks,
  workflowEdges,
  workflowSubflows,
} from '@sim/db'
import { sealBlockSubBlocks } from '@sim/db/sealed-json'
import { withUtcTimestamps } from '@sim/db/timestamps'
import { createLogger } from '@sim/logger'
import { getActiveWorkflowContext } from '@sim/platform-authz/workflow'
import {
  BLOCK_OPERATIONS,
  BLOCKS_OPERATIONS,
  EDGE_OPERATIONS,
  EDGES_OPERATIONS,
  OPERATION_TARGETS,
  SUBBLOCK_OPERATIONS,
  SUBFLOW_OPERATIONS,
  VARIABLE_OPERATIONS,
  WORKFLOW_OPERATIONS,
} from '@sim/realtime-protocol/constants'
import { randomFloat } from '@sim/utils/random'
import { loadWorkflowFromNormalizedTablesRaw } from '@sim/workflow-persistence/load'
import { pruneWorkflowSourceMeta } from '@sim/workflow-persistence/source-meta'
import { mergeSubBlockValues } from '@sim/workflow-persistence/subblocks'
import type { DbOrTx } from '@sim/workflow-persistence/types'
import {
  filterAcyclicEdges,
  filterUniqueWorkflowEdges,
  getWorkflowBlockNameConflict,
  getWorkflowEdgeDropKind,
  isKnownWorkflowTriggerBlock,
  isWorkflowBlockAncestorLocked,
  isWorkflowBlockProtected,
  MAX_WORKFLOW_BLOCKS,
  normalizeWorkflowEdgeSourceHandle,
  normalizeWorkflowEdgeTargetHandle,
  preserveProtectedWorkflowBlocks,
  type WorkflowEdgeDropKind,
} from '@sim/workflow-types/workflow'
import { and, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { PgInsertValue } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { recordWorkflowEdit, type WorkflowEditCounts } from '@/database/edit-audit'
import { env } from '@/env'

const logger = createLogger('SocketDatabase')

interface PersistedEdgeRecord {
  sourceBlockId: string
  targetBlockId: string
  sourceHandle: string | null
  targetHandle: string | null
}

function toEdgeHandles(edge: PersistedEdgeRecord) {
  return {
    source: edge.sourceBlockId,
    target: edge.targetBlockId,
    sourceHandle: edge.sourceHandle,
    targetHandle: edge.targetHandle,
  }
}

interface EdgeAddCandidate {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  targetHandle?: string | null
}

function canonicalizeEdgeAddCandidate(edge: EdgeAddCandidate): EdgeAddCandidate {
  return {
    ...edge,
    sourceHandle: normalizeWorkflowEdgeSourceHandle(edge.sourceHandle),
    targetHandle: normalizeWorkflowEdgeTargetHandle(edge.targetHandle),
  }
}

type WorkflowScopedTable = typeof workflowBlocks | typeof workflowEdges | typeof workflowSubflows

/**
 * Inserts rows into a workflow-scoped table, updating rows that already exist
 * in `workflowId`. Row ids are unique across every workflow, so an upsert keyed
 * on `id` alone would overwrite another workflow's row: `setWhere` confines
 * the update to this workflow, and a conflict it skips leaves a row unreturned,
 * which aborts the transaction instead of dropping that row silently.
 */
async function upsertWorkflowRows<T extends WorkflowScopedTable>(
  tx: DbOrTx,
  table: T,
  workflowId: string,
  values: PgInsertValue<T>[],
  set: Partial<Record<keyof T['$inferInsert'], SQL>>
) {
  const written = await tx
    .insert(table)
    .values(values)
    .onConflictDoUpdate({ target: table.id, set, setWhere: eq(table.workflowId, workflowId) })
    .returning({ id: table.id })

  if (written.length !== values.length) {
    throw new Error('One or more ids already belong to another workflow')
  }
}

const SUBFLOW_UPSERT_SET = {
  config: sql`excluded.config`,
  updatedAt: sql`now()`,
} as const

const EDGE_UPSERT_SET = {
  sourceBlockId: sql`excluded.source_block_id`,
  targetBlockId: sql`excluded.target_block_id`,
  sourceHandle: sql`excluded.source_handle`,
  targetHandle: sql`excluded.target_handle`,
} as const

/** The stable `droppedCounts` key of each shared edge-drop rule, so counts aggregate across edges. */
const EDGE_DROP_REASONS: Record<WorkflowEdgeDropKind, string> = {
  missing_block: 'missing block',
  annotation_only: 'annotation-only block',
  trigger_target: 'trigger block target',
  scope: 'scope boundary',
}

interface FilterEdgesForPersistResult<T> {
  safeEdges: T[]
  droppedCounts: Record<string, number>
  droppedDuplicates: number
  droppedCyclic: number
}

/**
 * Runs the full server-side edge-add validation pipeline — missing block,
 * protected target, annotation-only block, trigger-block target, scope
 * boundary, duplicate, cycle — against one or more candidate edges. Shared by
 * the single-edge `ADD` and `BATCH_ADD_EDGES` handlers so the two paths
 * can't drift out of sync with each other, the same way the client and
 * realtime layers already share these rules via `@sim/workflow-types`.
 */
async function filterEdgesForPersist<T extends EdgeAddCandidate>(
  tx: any,
  workflowId: string,
  candidates: T[]
): Promise<FilterEdgesForPersistResult<T>> {
  const connectedBlockIds = new Set<string>()
  for (const edge of candidates) {
    connectedBlockIds.add(edge.source)
    connectedBlockIds.add(edge.target)
  }

  const connectedBlocks = await tx
    .select({
      id: workflowBlocks.id,
      type: workflowBlocks.type,
      locked: workflowBlocks.locked,
      triggerMode: workflowBlocks.triggerMode,
      data: workflowBlocks.data,
    })
    .from(workflowBlocks)
    .where(
      and(
        eq(workflowBlocks.workflowId, workflowId),
        inArray(workflowBlocks.id, Array.from(connectedBlockIds))
      )
    )

  type EdgeBlockRecord = (typeof connectedBlocks)[number]
  const blocksById: Record<string, EdgeBlockRecord> = Object.fromEntries(
    connectedBlocks.map((b: EdgeBlockRecord) => [b.id, b])
  )

  const parentIds = new Set<string>()
  for (const block of connectedBlocks) {
    const parentId = (block.data as Record<string, unknown> | null)?.parentId as string | undefined
    if (parentId && !blocksById[parentId]) {
      parentIds.add(parentId)
    }
  }

  if (parentIds.size > 0) {
    const parentBlocks = await tx
      .select({
        id: workflowBlocks.id,
        type: workflowBlocks.type,
        locked: workflowBlocks.locked,
        data: workflowBlocks.data,
      })
      .from(workflowBlocks)
      .where(
        and(
          eq(workflowBlocks.workflowId, workflowId),
          inArray(workflowBlocks.id, Array.from(parentIds))
        )
      )
    for (const b of parentBlocks) {
      blocksById[b.id] = b
    }
  }

  const droppedCounts: Record<string, number> = {}
  const countDrop = (reason: string) => {
    droppedCounts[reason] = (droppedCounts[reason] ?? 0) + 1
  }

  // The rule every save applies (getWorkflowEdgeDropKind), with realtime's protected-target check
  // after its missing-block rule.
  const structurallyValidEdges = candidates.filter((edge) => {
    const drop = getWorkflowEdgeDropKind(edge, blocksById, isKnownWorkflowTriggerBlock)
    if (drop !== 'missing_block' && isWorkflowBlockProtected(edge.target, blocksById)) {
      countDrop('protected target block')
      return false
    }
    if (drop) {
      countDrop(EDGE_DROP_REASONS[drop])
      return false
    }
    return true
  })

  if (structurallyValidEdges.length === 0) {
    return { safeEdges: [], droppedCounts, droppedDuplicates: 0, droppedCyclic: 0 }
  }

  const existingEdgesForCycleCheck: PersistedEdgeRecord[] = await tx
    .select({
      sourceBlockId: workflowEdges.sourceBlockId,
      targetBlockId: workflowEdges.targetBlockId,
      sourceHandle: workflowEdges.sourceHandle,
      targetHandle: workflowEdges.targetHandle,
    })
    .from(workflowEdges)
    .where(eq(workflowEdges.workflowId, workflowId))
  const existingEdgeEndpoints = existingEdgesForCycleCheck.map(toEdgeHandles)

  const uniqueEdges = filterUniqueWorkflowEdges(structurallyValidEdges, existingEdgeEndpoints)
  const safeEdges = filterAcyclicEdges(uniqueEdges, existingEdgeEndpoints)

  return {
    safeEdges,
    droppedCounts,
    droppedDuplicates: structurallyValidEdges.length - uniqueEdges.length,
    droppedCyclic: uniqueEdges.length - safeEdges.length,
  }
}

// Both realtime pools (this socketDb + the shared @sim/db pool) resolve the
// realtime-keyed URL when set, falling back to the shared DATABASE_URL.
const connectionString =
  resolveDbUrl('DATABASE_URL', process.env.SIM_DB_ROLE ?? 'realtime') ?? env.DATABASE_URL
// Realtime process footprint = this socketDb pool + the shared @sim/db pool.
const socketDb = drizzle(
  instrumentPoolClient(
    postgres(
      connectionString,
      // `withUtcTimestamps` — see `packages/db/timestamps.ts`.
      withUtcTimestamps({
        prepare: false,
        // See `packages/db/db.ts` — skips the per-connection pg_type roundtrip.
        fetch_types: false,
        idle_timeout: 10,
        connect_timeout: 20,
        max: 10,
        onnotice: () => {},
        connection: { application_name: process.env.DB_APP_NAME ?? 'sim-realtime' },
      })
    ),
    'socketDb'
  ),
  { schema }
)

const db = socketDb

const DEFAULT_LOOP_ITERATIONS = 5
const DEFAULT_PARALLEL_COUNT = 5
const DEFAULT_PARALLEL_BATCH_SIZE = 20

/** Minimal block shape needed for protection and descendant checks */
interface DbBlockRef {
  id: string
  locked?: boolean | null
  data: unknown
}

/** Every block of the workflow with the fields the lock checks read, keyed by id. */
async function loadLockBlocks(tx: DbOrTx, workflowId: string): Promise<Record<string, DbBlockRef>> {
  const rows = await tx
    .select({ id: workflowBlocks.id, locked: workflowBlocks.locked, data: workflowBlocks.data })
    .from(workflowBlocks)
    .where(eq(workflowBlocks.workflowId, workflowId))
  return Object.fromEntries(rows.map((row) => [row.id, row]))
}

/**
 * Finds all descendant block IDs of a container (recursive).
 * Works with raw DB block arrays.
 */
function findDbDescendants(containerId: string, allBlocks: DbBlockRef[]): string[] {
  const descendants: string[] = []
  const visited = new Set<string>()
  const stack = [containerId]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (visited.has(current)) continue
    visited.add(current)
    for (const b of allBlocks) {
      const pid = (b.data as Record<string, unknown> | null)?.parentId
      if (pid === current) {
        descendants.push(b.id)
        stack.push(b.id)
      }
    }
  }
  return descendants
}

enum SubflowType {
  LOOP = 'loop',
  PARALLEL = 'parallel',
}

function isSubflowBlockType(blockType: string): blockType is SubflowType {
  return Object.values(SubflowType).includes(blockType as SubflowType)
}

async function updateSubflowNodeList(dbOrTx: any, workflowId: string, parentId: string) {
  try {
    const childBlocks = await dbOrTx
      .select({ id: workflowBlocks.id })
      .from(workflowBlocks)
      .where(
        and(
          eq(workflowBlocks.workflowId, workflowId),
          sql`${workflowBlocks.data}->>'parentId' = ${parentId}`
        )
      )

    const childNodeIds = childBlocks.map((block: any) => block.id)

    const subflowData = await dbOrTx
      .select({ config: workflowSubflows.config })
      .from(workflowSubflows)
      .where(and(eq(workflowSubflows.id, parentId), eq(workflowSubflows.workflowId, workflowId)))
      .limit(1)

    if (subflowData.length > 0) {
      const updatedConfig = {
        ...subflowData[0].config,
        nodes: childNodeIds,
      }

      await dbOrTx
        .update(workflowSubflows)
        .set({
          config: updatedConfig,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowSubflows.id, parentId), eq(workflowSubflows.workflowId, workflowId)))

      logger.debug(`Updated subflow ${parentId} node list: [${childNodeIds.join(', ')}]`)
    }
  } catch (error) {
    logger.error(`Error updating subflow node list for ${parentId}:`, error)
  }
}

export async function getWorkflowState(workflowId: string) {
  try {
    const workflowData = await db
      .select()
      .from(workflow)
      .where(and(eq(workflow.id, workflowId), isNull(workflow.archivedAt)))
      .limit(1)

    if (!workflowData.length) {
      throw new Error(`Workflow ${workflowId} not found`)
    }

    const normalizedData = await loadWorkflowFromNormalizedTablesRaw(workflowId)

    if (normalizedData) {
      const finalState = {
        hasActiveWebhook: false,
        blocks: normalizedData.blocks,
        edges: normalizedData.edges,
        loops: normalizedData.loops,
        parallels: normalizedData.parallels,
        lastSaved: Date.now(),
        isDeployed: workflowData[0].isDeployed || false,
        deployedAt: workflowData[0].deployedAt,
      }

      return {
        ...workflowData[0],
        state: finalState,
        lastModified: Date.now(),
      }
    }
    return {
      ...workflowData[0],
      lastModified: Date.now(),
    }
  } catch (error) {
    logger.error(`Error fetching workflow state for ${workflowId}:`, error)
    throw error
  }
}

/** What a persisted operation means for the clients that applied its payload optimistically. */
export interface PersistedWorkflowOperation {
  /**
   * True when the stored graph kept lock-protected state the payload tried to change, so the
   * payload no longer describes what was saved and every client must re-sync from the server.
   */
  reconcile: boolean
}

export async function persistWorkflowOperation(
  workflowId: string,
  operation: any
): Promise<PersistedWorkflowOperation> {
  const startTime = Date.now()
  let reconcile = false
  const applied: WorkflowEditCounts = {}
  try {
    const { operation: op, target, payload, timestamp, userId } = operation

    const activeWorkflow = await getActiveWorkflowContext(workflowId)
    if (!activeWorkflow) {
      throw new Error(`Workflow ${workflowId} is archived or unavailable`)
    }

    if (op === BLOCK_OPERATIONS.UPDATE_POSITION && randomFloat() < 0.01) {
      logger.debug('Socket DB operation sample:', {
        operation: op,
        target,
        workflowId: `${workflowId.substring(0, 8)}...`,
      })
    }

    await db.transaction(async (tx) => {
      // This UPDATE is also this workflow's write-serialization point, not
      // just a timestamp bump: it takes a row lock on `workflow` for the
      // rest of the transaction, so two concurrent persistWorkflowOperation
      // calls for the same workflowId cannot interleave — the second blocks
      // here until the first commits or rolls back. Every handler dispatched
      // below (including the edge-add validate-then-insert sequence in
      // filterEdgesForPersist) relies on this to read a consistent snapshot;
      // do not make this UPDATE conditional/skippable as an optimization
      // without replacing the serialization it provides.
      await tx
        .update(workflow)
        .set({ updatedAt: new Date(timestamp) })
        .where(eq(workflow.id, workflowId))

      switch (target) {
        case OPERATION_TARGETS.BLOCK:
          await handleBlockOperationTx(tx, workflowId, op, payload, applied)
          break
        case OPERATION_TARGETS.BLOCKS:
          reconcile = (await handleBlocksOperationTx(tx, workflowId, op, payload, applied)) === true
          break
        case OPERATION_TARGETS.EDGE:
          await handleEdgeOperationTx(tx, workflowId, op, payload, applied)
          break
        case OPERATION_TARGETS.EDGES:
          await handleEdgesOperationTx(tx, workflowId, op, payload, applied)
          break
        case OPERATION_TARGETS.SUBFLOW:
          reconcile = await handleSubflowOperationTx(tx, workflowId, op, payload, applied)
          break
        case OPERATION_TARGETS.SUBBLOCK:
          await handleSubblockOperationTx(tx, workflowId, op, payload, applied)
          break
        case OPERATION_TARGETS.VARIABLE:
          await handleVariableOperationTx(tx, workflowId, op, payload, applied)
          break
        case OPERATION_TARGETS.WORKFLOW:
          reconcile = await handleWorkflowOperationTx(tx, workflowId, op, payload, applied)
          break
        default:
          throw new Error(`Unknown operation target: ${target}`)
      }
    })

    if (
      target === OPERATION_TARGETS.BLOCKS &&
      op === BLOCKS_OPERATIONS.BATCH_TOGGLE_LOCKED &&
      userId
    ) {
      auditWorkflowLockToggle(workflowId, userId).catch((error) => {
        logger.error('Failed to audit workflow lock toggle', { error, workflowId })
      })
    }

    if (userId) {
      recordWorkflowEdit({
        workflowId,
        workflowName: activeWorkflow.workflow.name,
        workspaceId: activeWorkflow.workspaceId,
        actorId: userId,
        counts: applied,
      })
    }

    const duration = Date.now() - startTime
    if (duration > 100) {
      logger.warn('Slow socket DB operation:', {
        operation: operation.operation,
        target: operation.target,
        duration: `${duration}ms`,
        workflowId: `${workflowId.substring(0, 8)}...`,
      })
    }
    return { reconcile }
  } catch (error) {
    const duration = Date.now() - startTime
    logger.error(
      `❌ Error persisting workflow operation (${operation.operation} on ${operation.target}) after ${duration}ms:`,
      error
    )
    throw error
  }
}

/**
 * Records an audit log entry when all blocks in a workflow are locked or unlocked.
 * Only audits workflow-level transitions (all locked or all unlocked), not partial toggles.
 */
async function auditWorkflowLockToggle(workflowId: string, actorId: string): Promise<void> {
  const [wf] = await db
    .select({ name: workflow.name, workspaceId: workflow.workspaceId })
    .from(workflow)
    .where(eq(workflow.id, workflowId))

  if (!wf) return

  const blocks = await db
    .select({ locked: workflowBlocks.locked })
    .from(workflowBlocks)
    .where(eq(workflowBlocks.workflowId, workflowId))

  if (blocks.length === 0) return

  const allLocked = blocks.every((b) => b.locked)
  const allUnlocked = blocks.every((b) => !b.locked)

  // Only audit workflow-level transitions, not partial toggles
  if (!allLocked && !allUnlocked) return

  recordAudit({
    workspaceId: wf.workspaceId,
    actorId,
    action: allLocked ? AuditAction.WORKFLOW_LOCKED : AuditAction.WORKFLOW_UNLOCKED,
    resourceType: AuditResourceType.WORKFLOW,
    resourceId: workflowId,
    resourceName: wf.name,
    description: allLocked ? `Locked workflow "${wf.name}"` : `Unlocked workflow "${wf.name}"`,
    metadata: { blockCount: blocks.length },
  })
}

async function handleBlockOperationTx(
  tx: any,
  workflowId: string,
  operation: string,
  payload: any,
  applied: WorkflowEditCounts
) {
  switch (operation) {
    case BLOCK_OPERATIONS.UPDATE_POSITION: {
      if (!payload.id || !payload.position) {
        throw new Error('Missing required fields for update position operation')
      }

      if (payload.commit !== true) {
        return
      }

      const updateResult = await tx
        .update(workflowBlocks)
        .set({
          positionX: payload.position.x,
          positionY: payload.position.y,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .returning({ id: workflowBlocks.id })

      if (updateResult.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }
      break
    }

    case BLOCK_OPERATIONS.UPDATE_NAME: {
      if (!payload.id || !payload.name) {
        throw new Error('Missing required fields for update name operation')
      }

      const blockToRename = await tx
        .select({
          id: workflowBlocks.id,
          locked: workflowBlocks.locked,
          data: workflowBlocks.data,
        })
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .limit(1)

      if (blockToRename.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      const block = blockToRename[0]
      const parentId = (block.data as Record<string, unknown> | null)?.parentId as
        string | undefined

      if (block.locked) {
        logger.info(`Skipping rename of locked block ${payload.id}`)
        break
      }

      if (parentId) {
        const parentBlock = await tx
          .select({ locked: workflowBlocks.locked })
          .from(workflowBlocks)
          .where(and(eq(workflowBlocks.id, parentId), eq(workflowBlocks.workflowId, workflowId)))
          .limit(1)

        if (parentBlock.length > 0 && parentBlock[0].locked) {
          logger.info(`Skipping rename of block ${payload.id} - parent ${parentId} is locked`)
          break
        }
      }

      const siblingBlocks = await tx
        .select({ id: workflowBlocks.id, name: workflowBlocks.name })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.workflowId, workflowId))
      const siblingNamesById: Record<string, string> = Object.fromEntries(
        siblingBlocks.map((b: { id: string; name: string }) => [b.id, b.name])
      )

      const nameConflict = getWorkflowBlockNameConflict(payload.id, payload.name, siblingNamesById)
      if (nameConflict) {
        logger.info(
          `Skipping rename of block ${payload.id} - name conflict: ${nameConflict.reason}`
        )
        break
      }

      await tx
        .update(workflowBlocks)
        .set({
          name: payload.name,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))

      applied.blocksUpdated = 1
      logger.debug(`Updated block name: ${payload.id} -> "${payload.name}"`)
      break
    }

    case BLOCK_OPERATIONS.TOGGLE_ENABLED: {
      if (!payload.id) {
        throw new Error('Missing block ID for toggle enabled operation')
      }

      const currentBlock = await tx
        .select({ enabled: workflowBlocks.enabled })
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .limit(1)

      if (currentBlock.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      const newEnabledState = !currentBlock[0].enabled

      await tx
        .update(workflowBlocks)
        .set({
          enabled: newEnabledState,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))

      applied.blocksUpdated = 1
      logger.debug(`Toggled block enabled: ${payload.id} -> ${newEnabledState}`)
      break
    }

    case BLOCK_OPERATIONS.UPDATE_PARENT: {
      if (!payload.id) {
        throw new Error('Missing block ID for update parent operation')
      }

      // Fetch current parent to update subflow node list when detaching or reparenting
      const [existing] = await tx
        .select({
          id: workflowBlocks.id,
          parentId: sql<string | null>`${workflowBlocks.data}->>'parentId'`,
        })
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .limit(1)

      const isRemovingFromParent = !payload.parentId

      const [currentBlock] = await tx
        .select({ data: workflowBlocks.data })
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .limit(1)

      const currentData = currentBlock?.data || {}

      const { parentId: _removedParentId, extent: _removedExtent, ...restData } = currentData
      const updatedData = isRemovingFromParent
        ? restData
        : {
            ...restData,
            ...(payload.parentId ? { parentId: payload.parentId } : {}),
            ...(payload.extent ? { extent: payload.extent } : {}),
          }

      const updateResult = await tx
        .update(workflowBlocks)
        .set({
          data: updatedData,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .returning({ id: workflowBlocks.id })

      if (updateResult.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      if (payload.parentId) {
        await updateSubflowNodeList(tx, workflowId, payload.parentId)
      }
      if (existing?.parentId && existing.parentId !== payload.parentId) {
        await updateSubflowNodeList(tx, workflowId, existing.parentId)
      }

      applied.blocksUpdated = 1
      logger.debug(
        `Updated block parent: ${payload.id} -> parent: ${payload.parentId || 'null'}, extent: ${payload.extent || 'null'}${
          isRemovingFromParent ? ' (cleared data JSON)' : ''
        }`
      )
      break
    }

    case BLOCK_OPERATIONS.UPDATE_ADVANCED_MODE: {
      if (!payload.id || payload.advancedMode === undefined) {
        throw new Error('Missing required fields for update advanced mode operation')
      }

      const updateResult = await tx
        .update(workflowBlocks)
        .set({
          advancedMode: payload.advancedMode,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .returning({ id: workflowBlocks.id })

      if (updateResult.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      applied.blocksUpdated = 1
      logger.debug(`Updated block advanced mode: ${payload.id} -> ${payload.advancedMode}`)
      break
    }

    case BLOCK_OPERATIONS.UPDATE_ERROR_ENABLED: {
      if (!payload.id || payload.errorEnabled === undefined) {
        throw new Error('Missing required fields for update error enabled operation')
      }

      const updateResult = await tx
        .update(workflowBlocks)
        .set({
          errorEnabled: payload.errorEnabled,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .returning({ id: workflowBlocks.id })

      if (updateResult.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      applied.blocksUpdated = 1
      logger.debug(`Updated block error output: ${payload.id} -> ${payload.errorEnabled}`)
      break
    }

    case BLOCK_OPERATIONS.UPDATE_RETRY: {
      if (!payload.id || payload.retry === undefined) {
        throw new Error('Missing required fields for update retry operation')
      }

      const updateResult = await tx
        .update(workflowBlocks)
        .set({
          /**
           * Persisted verbatim, including a disabled policy, so the numbers a
           * builder configured survive switching retry off and back on. NULL stays
           * reserved for a block that never had a policy at all; whether a stored
           * policy actually runs is decided by `resolveBlockRetryConfig` at
           * execution time, never by the column being present.
           */
          retry: payload.retry,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .returning({ id: workflowBlocks.id })

      if (updateResult.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      applied.blocksUpdated = 1
      logger.debug(`Updated block retry: ${payload.id} -> ${payload.retry.enabled}`)
      break
    }

    case BLOCK_OPERATIONS.UPDATE_CANONICAL_MODE: {
      if (!payload.id || !payload.canonicalId || !payload.canonicalMode) {
        throw new Error('Missing required fields for update canonical mode operation')
      }

      const existingBlock = await tx
        .select({ data: workflowBlocks.data })
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .limit(1)

      const currentData = (existingBlock?.[0]?.data as Record<string, unknown>) || {}
      const currentCanonicalModes = (currentData.canonicalModes as Record<string, unknown>) || {}
      const canonicalModes = {
        ...currentCanonicalModes,
        [payload.canonicalId]: payload.canonicalMode,
      }

      const updateResult = await tx
        .update(workflowBlocks)
        .set({
          data: {
            ...currentData,
            canonicalModes,
          },
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .returning({ id: workflowBlocks.id })

      if (updateResult.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      applied.blocksUpdated = 1
      logger.debug(
        `Updated block canonical mode: ${payload.id} -> ${payload.canonicalId}: ${payload.canonicalMode}`
      )
      break
    }

    case BLOCK_OPERATIONS.REPLACE_CANONICAL_MODES: {
      if (!payload.id || !payload.data?.canonicalModes) {
        throw new Error('Missing required fields for replace canonical modes operation')
      }

      const existingBlock = await tx
        .select({ data: workflowBlocks.data })
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .limit(1)

      const currentData = (existingBlock?.[0]?.data as Record<string, unknown>) || {}

      const updateResult = await tx
        .update(workflowBlocks)
        .set({
          data: {
            ...currentData,
            canonicalModes: payload.data.canonicalModes,
          },
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .returning({ id: workflowBlocks.id })

      if (updateResult.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      applied.blocksUpdated = 1
      logger.debug(`Replaced block canonical modes: ${payload.id}`)
      break
    }

    case BLOCK_OPERATIONS.TOGGLE_HANDLES: {
      if (!payload.id || payload.horizontalHandles === undefined) {
        throw new Error('Missing required fields for toggle handles operation')
      }

      const updateResult = await tx
        .update(workflowBlocks)
        .set({
          horizontalHandles: payload.horizontalHandles,
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
        .returning({ id: workflowBlocks.id })

      if (updateResult.length === 0) {
        throw new Error(`Block ${payload.id} not found in workflow ${workflowId}`)
      }

      logger.debug(
        `Updated block handles: ${payload.id} -> ${payload.horizontalHandles ? 'horizontal' : 'vertical'}`
      )
      break
    }

    default:
      logger.warn(`Unknown block operation: ${operation}`)
      throw new Error(`Unsupported block operation: ${operation}`)
  }
}

async function handleBlocksOperationTx(
  tx: any,
  workflowId: string,
  operation: string,
  payload: any,
  applied: WorkflowEditCounts
) {
  switch (operation) {
    case BLOCKS_OPERATIONS.BATCH_UPDATE_POSITIONS: {
      const { updates } = payload
      if (!Array.isArray(updates)) return

      // UPDATE ... FROM applies an arbitrary row for a repeated id, so keep the last entry for each.
      const positions = new Map<string, { x: number; y: number }>()
      for (const { id, position } of updates) {
        if (id && position) positions.set(id, position)
      }
      if (positions.size === 0) return

      const moved = sql.join(
        Array.from(positions, ([id, { x, y }]) => sql`(${id}, ${x}::numeric, ${y}::numeric)`),
        sql`, `
      )
      await tx
        .update(workflowBlocks)
        .set({ positionX: sql`moved.x`, positionY: sql`moved.y` })
        .from(sql`(VALUES ${moved}) AS moved(id, x, y)`)
        .where(and(eq(workflowBlocks.id, sql`moved.id`), eq(workflowBlocks.workflowId, workflowId)))
      break
    }

    case BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS: {
      const { blocks, edges, loops, parallels, subBlockValues } = payload

      logger.info(`Batch adding blocks to workflow ${workflowId}`, {
        blockCount: blocks?.length || 0,
        edgeCount: edges?.length || 0,
        loopCount: Object.keys(loops || {}).length,
        parallelCount: Object.keys(parallels || {}).length,
      })

      const lockBlocks = await loadLockBlocks(tx, workflowId)
      const isProtected = (id: string) => isWorkflowBlockProtected(id, lockBlocks)

      // Lock state is admin-only, so an add never writes the lock flag, overwrites a protected
      // block or its loop/parallel config, nor places a block inside a locked container.
      let reconcile = false
      const rejectedBlockIds = new Set<string>()
      const landed: Record<string, DbBlockRef> = { ...lockBlocks }

      if (blocks && blocks.length > 0) {
        const incoming = blocks as Array<Record<string, unknown>>
        // Added blocks land unlocked, so one is refused exactly when it is protected now or
        // would sit under a locked ancestor once the whole batch lands.
        for (const block of incoming) {
          const id = block.id as string
          if (!isProtected(id)) landed[id] = { id, locked: false, data: block.data }
        }
        for (const block of incoming) {
          const id = block.id as string
          if (isProtected(id) || isWorkflowBlockAncestorLocked(id, landed)) rejectedBlockIds.add(id)
        }
        const allowedBlocks = incoming.filter((block) => !rejectedBlockIds.has(block.id as string))
        if (rejectedBlockIds.size > 0) {
          logger.info('Skipping blocks that are locked or inside a locked container', {
            count: rejectedBlockIds.size,
          })
        }
        reconcile = rejectedBlockIds.size > 0 || incoming.some((block) => block.locked)

        if (allowedBlocks.length === 0) {
          logger.info('All blocks filtered out due to locks, skipping add')
          return reconcile
        }

        // The workflow row lock taken in persistWorkflowOperation serializes this count with
        // every other write, so repeated batches cannot grow a workflow past the shared cap.
        const existingBlockCount = Object.keys(lockBlocks).length
        const newBlockCount = allowedBlocks.filter(
          (block) => !Object.hasOwn(lockBlocks, block.id as string)
        ).length
        if (existingBlockCount + newBlockCount > MAX_WORKFLOW_BLOCKS) {
          logger.warn('Refusing batch add past the workflow block cap', {
            existingBlockCount,
            newBlockCount,
            max: MAX_WORKFLOW_BLOCKS,
          })
          return true
        }

        const blockValues = allowedBlocks.map((block: Record<string, unknown>) => {
          const blockId = block.id as string
          const mergedSubBlocks = mergeSubBlockValues(
            block.subBlocks as Record<string, unknown>,
            subBlockValues?.[blockId]
          )

          return {
            id: blockId,
            workflowId,
            type: block.type as string,
            name: block.name as string,
            positionX: String((block.position as { x: number; y: number }).x),
            positionY: String((block.position as { x: number; y: number }).y),
            data: (block.data as Record<string, unknown> | undefined) || {},
            subBlocks: sealBlockSubBlocks(block.type as string, mergedSubBlocks),
            outputs: (block.outputs as Record<string, unknown>) || {},
            enabled: (block.enabled as boolean) ?? true,
            horizontalHandles: (block.horizontalHandles as boolean) ?? true,
            advancedMode: (block.advancedMode as boolean) ?? false,
            triggerMode: (block.triggerMode as boolean) ?? false,
            errorEnabled: (block.errorEnabled as boolean) ?? false,
            retry: (block.retry as Record<string, unknown> | undefined) ?? null,
            height: String((block.height as number) || 0),
          }
        })

        await upsertWorkflowRows(tx, workflowBlocks, workflowId, blockValues, {
          type: sql`excluded.type`,
          name: sql`excluded.name`,
          positionX: sql`excluded.position_x`,
          positionY: sql`excluded.position_y`,
          enabled: sql`excluded.enabled`,
          horizontalHandles: sql`excluded.horizontal_handles`,
          advancedMode: sql`excluded.advanced_mode`,
          triggerMode: sql`excluded.trigger_mode`,
          errorEnabled: sql`excluded.error_enabled`,
          retry: sql`excluded.retry`,
          height: sql`excluded.height`,
          subBlocks: sql`excluded.sub_blocks`,
          outputs: sql`excluded.outputs`,
          data: sql`excluded.data`,
          updatedAt: sql`now()`,
        })

        applied.blocksAdded = allowedBlocks.length

        // Create subflow entries for loop/parallel blocks (skip if already in payload)
        const loopIds = new Set(loops ? Object.keys(loops) : [])
        const parallelIds = new Set(parallels ? Object.keys(parallels) : [])
        const defaultSubflows = []
        for (const block of allowedBlocks) {
          const blockId = block.id as string
          if (block.type === 'loop' && !loopIds.has(blockId)) {
            defaultSubflows.push({
              id: blockId,
              workflowId,
              type: 'loop',
              config: { loopType: 'for', iterations: DEFAULT_LOOP_ITERATIONS, nodes: [] },
            })
          } else if (block.type === 'parallel' && !parallelIds.has(blockId)) {
            defaultSubflows.push({
              id: blockId,
              workflowId,
              type: 'parallel',
              config: {
                parallelType: 'count',
                count: DEFAULT_PARALLEL_COUNT,
                batchSize: DEFAULT_PARALLEL_BATCH_SIZE,
                nodes: [],
              },
            })
          }
        }
        if (defaultSubflows.length > 0) {
          await upsertWorkflowRows(
            tx,
            workflowSubflows,
            workflowId,
            defaultSubflows,
            SUBFLOW_UPSERT_SET
          )
        }

        const parentIds = new Set<string>()
        for (const block of allowedBlocks) {
          const parentId = (block.data as Record<string, unknown>)?.parentId as string | undefined
          if (parentId) {
            parentIds.add(parentId)
          }
        }
        for (const parentId of parentIds) {
          await updateSubflowNodeList(tx, workflowId, parentId)
        }
      }

      if (edges && edges.length > 0) {
        // Runs after the block insert above, so filterEdgesForPersist's
        // blocksById lookup (a plain `tx.select` from `workflowBlocks`) also
        // sees the blocks this same batch just inserted — reads observe a
        // transaction's own prior writes.
        const candidates: EdgeAddCandidate[] = (edges as Array<Record<string, unknown>>).map((e) =>
          canonicalizeEdgeAddCandidate({
            id: e.id as string,
            source: e.source as string,
            target: e.target as string,
            sourceHandle: (e.sourceHandle as string | null) ?? null,
            targetHandle: (e.targetHandle as string | null) ?? null,
          })
        )

        const { safeEdges, droppedCounts, droppedDuplicates, droppedCyclic } =
          await filterEdgesForPersist(tx, workflowId, candidates)

        if (safeEdges.length < edges.length) {
          logger.info(`Dropped ${edges.length - safeEdges.length} invalid edge(s)`, {
            droppedCounts,
            droppedDuplicates,
            droppedCyclic,
          })
        }
        if (droppedCounts['protected target block']) reconcile = true

        if (safeEdges.length > 0) {
          const edgeValues = safeEdges.map((edge) => ({
            id: edge.id as string,
            workflowId,
            sourceBlockId: edge.source,
            targetBlockId: edge.target,
            sourceHandle: normalizeWorkflowEdgeSourceHandle(edge.sourceHandle),
            targetHandle: normalizeWorkflowEdgeTargetHandle(edge.targetHandle),
          }))

          await upsertWorkflowRows(tx, workflowEdges, workflowId, edgeValues, EDGE_UPSERT_SET)
          applied.connectionsAdded = safeEdges.length
        }
      }

      const subflowEntries = [
        ...Object.entries(loops || {}).map(([id, config]) => ({ id, type: 'loop', config })),
        ...Object.entries(parallels || {}).map(([id, config]) => ({
          id,
          type: 'parallel',
          config,
        })),
      ]
      // A loop or parallel config belongs to its container block, so one for a block that is
      // neither stored nor added here would only leave an orphan row behind.
      const subflowValues = subflowEntries
        .filter(
          (subflow) =>
            Object.hasOwn(landed, subflow.id) &&
            !isProtected(subflow.id) &&
            !rejectedBlockIds.has(subflow.id)
        )
        .map((subflow) => ({
          ...subflow,
          workflowId,
          config: subflow.config as Record<string, unknown>,
        }))
      if (subflowValues.length < subflowEntries.length) {
        logger.info('Skipping loop/parallel config of locked or missing containers')
        reconcile = true
      }
      if (subflowValues.length > 0) {
        await upsertWorkflowRows(
          tx,
          workflowSubflows,
          workflowId,
          subflowValues,
          SUBFLOW_UPSERT_SET
        )
      }

      logger.info(`Successfully batch added blocks to workflow ${workflowId}`)
      return reconcile
    }

    case BLOCKS_OPERATIONS.BATCH_REMOVE_BLOCKS: {
      const { ids } = payload
      if (!Array.isArray(ids) || ids.length === 0) {
        return
      }

      logger.info(`Batch removing ${ids.length} blocks from workflow ${workflowId}`)

      const allBlocks = await tx
        .select({
          id: workflowBlocks.id,
          type: workflowBlocks.type,
          locked: workflowBlocks.locked,
          data: workflowBlocks.data,
        })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.workflowId, workflowId))

      type BlockRecord = (typeof allBlocks)[number]
      const blocksById: Record<string, BlockRecord> = Object.fromEntries(
        allBlocks.map((b: BlockRecord) => [b.id, b])
      )

      const deletableIds = ids.filter((id) => !isWorkflowBlockProtected(id, blocksById))
      if (deletableIds.length === 0) {
        logger.info('All requested blocks are protected, skipping deletion')
        return
      }

      if (deletableIds.length < ids.length) {
        logger.info(
          `Filtered out ${ids.length - deletableIds.length} protected blocks from deletion`
        )
      }

      const allBlocksToDelete = new Set<string>(deletableIds)

      for (const id of deletableIds) {
        const block = blocksById[id]
        if (block && isSubflowBlockType(block.type)) {
          for (const descId of findDbDescendants(id, allBlocks)) {
            allBlocksToDelete.add(descId)
          }
        }
      }

      const blockIdsArray = Array.from(allBlocksToDelete)

      // Collect parent IDs BEFORE deleting blocks (use blocksById, already fetched)
      const parentIds = new Set<string>()
      for (const id of deletableIds) {
        const block = blocksById[id]
        const parentId = (block?.data as Record<string, unknown> | null)?.parentId as
          string | undefined
        if (parentId) {
          parentIds.add(parentId)
        }
      }

      // Webhook rows are only created at deploy time (saveTriggerWebhooksForDeploy in
      // lib/webhooks/deploy.ts) with deploymentVersionId set; their external-subscription
      // lifecycle is managed by deploy.ts and lifecycle.ts.
      // Removing a trigger block from the draft canvas does not touch any webhook rows.

      await tx
        .delete(workflowEdges)
        .where(
          and(
            eq(workflowEdges.workflowId, workflowId),
            or(
              inArray(workflowEdges.sourceBlockId, blockIdsArray),
              inArray(workflowEdges.targetBlockId, blockIdsArray)
            )
          )
        )

      await tx
        .delete(workflowSubflows)
        .where(
          and(
            eq(workflowSubflows.workflowId, workflowId),
            inArray(workflowSubflows.id, blockIdsArray)
          )
        )

      await tx
        .delete(workflowBlocks)
        .where(
          and(eq(workflowBlocks.workflowId, workflowId), inArray(workflowBlocks.id, blockIdsArray))
        )

      for (const parentId of parentIds) {
        await updateSubflowNodeList(tx, workflowId, parentId)
      }

      await pruneWorkflowSourceMeta(tx, workflowId, {
        blocks: (id) => !allBlocksToDelete.has(id),
      })

      applied.blocksRemoved = blockIdsArray.filter((id) => blocksById[id]).length

      logger.info(
        `Successfully batch removed ${blockIdsArray.length} blocks from workflow ${workflowId}`
      )
      break
    }

    case BLOCKS_OPERATIONS.BATCH_TOGGLE_ENABLED: {
      const { blockIds } = payload
      if (!Array.isArray(blockIds) || blockIds.length === 0) {
        return
      }

      logger.info(
        `Batch toggling enabled state for ${blockIds.length} blocks in workflow ${workflowId}`
      )

      const allBlocks = await tx
        .select({
          id: workflowBlocks.id,
          enabled: workflowBlocks.enabled,
          locked: workflowBlocks.locked,
          type: workflowBlocks.type,
          data: workflowBlocks.data,
        })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.workflowId, workflowId))

      type BlockRecord = (typeof allBlocks)[number]
      const blocksById: Record<string, BlockRecord> = Object.fromEntries(
        allBlocks.map((b: BlockRecord) => [b.id, b])
      )
      const blocksToToggle = new Set<string>()

      for (const id of blockIds) {
        const block = blocksById[id]
        if (!block || isWorkflowBlockProtected(id, blocksById)) continue

        blocksToToggle.add(id)

        if (block.type === 'loop' || block.type === 'parallel') {
          for (const descId of findDbDescendants(id, allBlocks)) {
            if (!isWorkflowBlockProtected(descId, blocksById)) {
              blocksToToggle.add(descId)
            }
          }
        }
      }

      // Determine target enabled state based on first toggleable block
      if (blocksToToggle.size === 0) break
      const firstToggleableId = Array.from(blocksToToggle)[0]
      const firstBlock = blocksById[firstToggleableId]
      if (!firstBlock) break
      const targetEnabled = !firstBlock.enabled

      for (const blockId of blocksToToggle) {
        await tx
          .update(workflowBlocks)
          .set({
            enabled: targetEnabled,
            updatedAt: new Date(),
          })
          .where(and(eq(workflowBlocks.id, blockId), eq(workflowBlocks.workflowId, workflowId)))
      }

      applied.blocksUpdated = blocksToToggle.size
      logger.debug(`Batch toggled enabled state for ${blocksToToggle.size} blocks`)
      break
    }

    case BLOCKS_OPERATIONS.BATCH_TOGGLE_HANDLES: {
      const { blockIds } = payload
      if (!Array.isArray(blockIds) || blockIds.length === 0) {
        return
      }

      logger.info(`Batch toggling handles for ${blockIds.length} blocks in workflow ${workflowId}`)

      const allBlocks = await tx
        .select({
          id: workflowBlocks.id,
          horizontalHandles: workflowBlocks.horizontalHandles,
          locked: workflowBlocks.locked,
          data: workflowBlocks.data,
        })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.workflowId, workflowId))

      type HandleBlockRecord = (typeof allBlocks)[number]
      const blocksById: Record<string, HandleBlockRecord> = Object.fromEntries(
        allBlocks.map((b: HandleBlockRecord) => [b.id, b])
      )

      const blocksToToggle = blockIds.filter(
        (id) => blocksById[id] && !isWorkflowBlockProtected(id, blocksById)
      )
      if (blocksToToggle.length === 0) {
        logger.info('All requested blocks are protected, skipping handles toggle')
        break
      }

      for (const blockId of blocksToToggle) {
        const block = blocksById[blockId]
        await tx
          .update(workflowBlocks)
          .set({
            horizontalHandles: !block.horizontalHandles,
            updatedAt: new Date(),
          })
          .where(and(eq(workflowBlocks.id, blockId), eq(workflowBlocks.workflowId, workflowId)))
      }

      logger.debug(`Batch toggled handles for ${blocksToToggle.length} blocks`)
      break
    }

    case BLOCKS_OPERATIONS.BATCH_TOGGLE_LOCKED: {
      const { blockIds } = payload
      if (!Array.isArray(blockIds) || blockIds.length === 0) {
        return
      }

      logger.info(`Batch toggling locked for ${blockIds.length} blocks in workflow ${workflowId}`)

      const allBlocks = await tx
        .select({
          id: workflowBlocks.id,
          locked: workflowBlocks.locked,
          type: workflowBlocks.type,
          data: workflowBlocks.data,
        })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.workflowId, workflowId))

      type LockedBlockRecord = (typeof allBlocks)[number]
      const blocksById: Record<string, LockedBlockRecord> = Object.fromEntries(
        allBlocks.map((b: LockedBlockRecord) => [b.id, b])
      )
      const blocksToToggle = new Set<string>()

      for (const id of blockIds) {
        const block = blocksById[id]
        if (!block) continue

        blocksToToggle.add(id)

        if (block.type === 'loop' || block.type === 'parallel') {
          for (const descId of findDbDescendants(id, allBlocks)) {
            blocksToToggle.add(descId)
          }
        }
      }

      // Determine target locked state based on first toggleable block
      if (blocksToToggle.size === 0) break
      const firstToggleableId = Array.from(blocksToToggle)[0]
      const firstBlock = blocksById[firstToggleableId]
      if (!firstBlock) break
      const targetLocked = !firstBlock.locked

      for (const blockId of blocksToToggle) {
        await tx
          .update(workflowBlocks)
          .set({
            locked: targetLocked,
            updatedAt: new Date(),
          })
          .where(and(eq(workflowBlocks.id, blockId), eq(workflowBlocks.workflowId, workflowId)))
      }

      applied.blocksUpdated = blocksToToggle.size
      logger.debug(`Batch toggled locked for ${blocksToToggle.size} blocks`)
      break
    }

    case BLOCKS_OPERATIONS.BATCH_UPDATE_PARENT: {
      const { updates } = payload
      if (!Array.isArray(updates) || updates.length === 0) {
        return
      }

      logger.info(`Batch updating parent for ${updates.length} blocks in workflow ${workflowId}`)

      const allBlocks = await tx
        .select({
          id: workflowBlocks.id,
          locked: workflowBlocks.locked,
          data: workflowBlocks.data,
        })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.workflowId, workflowId))

      type ParentBlockRecord = (typeof allBlocks)[number]
      const blocksById: Record<string, ParentBlockRecord> = Object.fromEntries(
        allBlocks.map((b: ParentBlockRecord) => [b.id, b])
      )

      const updatedIds = new Set<string>()
      for (const update of updates) {
        const { id, parentId, position } = update
        if (!id) continue

        if (isWorkflowBlockProtected(id, blocksById)) {
          logger.info(`Skipping block ${id} parent update - block is protected`)
          continue
        }

        // Skip if trying to move into a locked container (or any of its ancestors)
        if (parentId && isWorkflowBlockProtected(parentId, blocksById)) {
          logger.info(`Skipping block ${id} parent update - target parent ${parentId} is protected`)
          continue
        }

        // Fetch current parent to update subflow node lists
        const existing = blocksById[id]
        const existingParentId = (existing?.data as Record<string, unknown> | null)?.parentId as
          string | undefined

        if (!existing) {
          logger.warn(`Block ${id} not found for batch-update-parent`)
          continue
        }

        const isRemovingFromParent = !parentId

        const [currentBlock] = await tx
          .select({
            data: workflowBlocks.data,
            positionX: workflowBlocks.positionX,
            positionY: workflowBlocks.positionY,
          })
          .from(workflowBlocks)
          .where(and(eq(workflowBlocks.id, id), eq(workflowBlocks.workflowId, workflowId)))
          .limit(1)

        const currentData = currentBlock?.data || {}

        const { parentId: _removedParentId, extent: _removedExtent, ...restData } = currentData
        const updatedData = isRemovingFromParent
          ? restData
          : {
              ...restData,
              ...(parentId ? { parentId, extent: 'parent' } : {}),
            }

        await tx
          .update(workflowBlocks)
          .set({
            positionX: position?.x ?? currentBlock?.positionX ?? 0,
            positionY: position?.y ?? currentBlock?.positionY ?? 0,
            data: updatedData,
            updatedAt: new Date(),
          })
          .where(and(eq(workflowBlocks.id, id), eq(workflowBlocks.workflowId, workflowId)))
        updatedIds.add(id)

        if (parentId) {
          await updateSubflowNodeList(tx, workflowId, parentId)
        }
        if (existingParentId && existingParentId !== parentId) {
          await updateSubflowNodeList(tx, workflowId, existingParentId)
        }
      }

      applied.blocksUpdated = updatedIds.size
      logger.debug(`Batch updated parent for ${updates.length} blocks`)
      break
    }

    default:
      throw new Error(`Unsupported blocks operation: ${operation}`)
  }
}

async function handleEdgeOperationTx(
  tx: any,
  workflowId: string,
  operation: string,
  payload: any,
  applied: WorkflowEditCounts
) {
  switch (operation) {
    case EDGE_OPERATIONS.ADD: {
      if (!payload.id || !payload.source || !payload.target) {
        throw new Error('Missing required fields for add edge operation')
      }

      const candidate = canonicalizeEdgeAddCandidate({
        id: payload.id,
        source: payload.source,
        target: payload.target,
        sourceHandle: payload.sourceHandle ?? null,
        targetHandle: payload.targetHandle ?? null,
      })
      const { safeEdges, droppedCounts, droppedDuplicates } = await filterEdgesForPersist(
        tx,
        workflowId,
        [candidate]
      )

      if (safeEdges.length === 0) {
        const [structuralDropReason] = Object.keys(droppedCounts)
        const reason = structuralDropReason
          ? structuralDropReason
          : droppedDuplicates > 0
            ? 'duplicate edge already exists'
            : `would create a cycle: ${payload.source} -> ${payload.target}`
        logger.info(`Skipping edge add - ${reason}`)
        break
      }

      const [safeEdge] = safeEdges
      await tx.insert(workflowEdges).values({
        id: safeEdge.id,
        workflowId,
        sourceBlockId: safeEdge.source,
        targetBlockId: safeEdge.target,
        sourceHandle: normalizeWorkflowEdgeSourceHandle(safeEdge.sourceHandle),
        targetHandle: normalizeWorkflowEdgeTargetHandle(safeEdge.targetHandle),
      })

      applied.connectionsAdded = 1
      logger.debug(`Added edge ${payload.id}: ${payload.source} -> ${payload.target}`)
      break
    }

    case EDGE_OPERATIONS.REMOVE: {
      if (!payload.id) {
        throw new Error('Missing edge ID for remove operation')
      }

      const [edgeToRemove] = await tx
        .select({
          sourceBlockId: workflowEdges.sourceBlockId,
          targetBlockId: workflowEdges.targetBlockId,
        })
        .from(workflowEdges)
        .where(and(eq(workflowEdges.id, payload.id), eq(workflowEdges.workflowId, workflowId)))
        .limit(1)

      if (!edgeToRemove) {
        throw new Error(`Edge ${payload.id} not found in workflow ${workflowId}`)
      }

      const connectedBlocks = await tx
        .select({
          id: workflowBlocks.id,
          locked: workflowBlocks.locked,
          data: workflowBlocks.data,
        })
        .from(workflowBlocks)
        .where(
          and(
            eq(workflowBlocks.workflowId, workflowId),
            inArray(workflowBlocks.id, [edgeToRemove.sourceBlockId, edgeToRemove.targetBlockId])
          )
        )

      type RemoveEdgeBlockRecord = (typeof connectedBlocks)[number]
      const blocksById: Record<string, RemoveEdgeBlockRecord> = Object.fromEntries(
        connectedBlocks.map((b: RemoveEdgeBlockRecord) => [b.id, b])
      )

      const parentIds = new Set<string>()
      for (const block of connectedBlocks) {
        const parentId = (block.data as Record<string, unknown> | null)?.parentId as
          string | undefined
        if (parentId && !blocksById[parentId]) {
          parentIds.add(parentId)
        }
      }

      if (parentIds.size > 0) {
        const parentBlocks = await tx
          .select({
            id: workflowBlocks.id,
            locked: workflowBlocks.locked,
            data: workflowBlocks.data,
          })
          .from(workflowBlocks)
          .where(
            and(
              eq(workflowBlocks.workflowId, workflowId),
              inArray(workflowBlocks.id, Array.from(parentIds))
            )
          )
        for (const b of parentBlocks) {
          blocksById[b.id] = b
        }
      }

      if (isWorkflowBlockProtected(edgeToRemove.targetBlockId, blocksById)) {
        logger.info(`Skipping edge remove - target block is protected`)
        break
      }

      await tx
        .delete(workflowEdges)
        .where(and(eq(workflowEdges.id, payload.id), eq(workflowEdges.workflowId, workflowId)))

      applied.connectionsRemoved = 1
      logger.debug(`Removed edge ${payload.id} from workflow ${workflowId}`)
      break
    }

    default:
      logger.warn(`Unknown edge operation: ${operation}`)
      throw new Error(`Unsupported edge operation: ${operation}`)
  }
}

async function handleEdgesOperationTx(
  tx: any,
  workflowId: string,
  operation: string,
  payload: any,
  applied: WorkflowEditCounts
) {
  switch (operation) {
    case EDGES_OPERATIONS.BATCH_REMOVE_EDGES: {
      const { ids } = payload
      if (!Array.isArray(ids) || ids.length === 0) {
        logger.debug('No edge IDs provided for batch remove')
        return
      }

      logger.info(`Batch removing ${ids.length} edges from workflow ${workflowId}`)

      const edgesToRemove = await tx
        .select({
          id: workflowEdges.id,
          sourceBlockId: workflowEdges.sourceBlockId,
          targetBlockId: workflowEdges.targetBlockId,
        })
        .from(workflowEdges)
        .where(and(eq(workflowEdges.workflowId, workflowId), inArray(workflowEdges.id, ids)))

      if (edgesToRemove.length === 0) {
        logger.debug('No edges found to remove')
        return
      }

      type EdgeToRemove = (typeof edgesToRemove)[number]

      const connectedBlockIds = new Set<string>()
      edgesToRemove.forEach((e: EdgeToRemove) => {
        connectedBlockIds.add(e.sourceBlockId)
        connectedBlockIds.add(e.targetBlockId)
      })

      const connectedBlocks = await tx
        .select({
          id: workflowBlocks.id,
          locked: workflowBlocks.locked,
          data: workflowBlocks.data,
        })
        .from(workflowBlocks)
        .where(
          and(
            eq(workflowBlocks.workflowId, workflowId),
            inArray(workflowBlocks.id, Array.from(connectedBlockIds))
          )
        )

      type EdgeBlockRecord = (typeof connectedBlocks)[number]
      const blocksById: Record<string, EdgeBlockRecord> = Object.fromEntries(
        connectedBlocks.map((b: EdgeBlockRecord) => [b.id, b])
      )

      const parentIds = new Set<string>()
      for (const block of connectedBlocks) {
        const parentId = (block.data as Record<string, unknown> | null)?.parentId as
          string | undefined
        if (parentId && !blocksById[parentId]) {
          parentIds.add(parentId)
        }
      }

      if (parentIds.size > 0) {
        const parentBlocks = await tx
          .select({
            id: workflowBlocks.id,
            locked: workflowBlocks.locked,
            data: workflowBlocks.data,
          })
          .from(workflowBlocks)
          .where(
            and(
              eq(workflowBlocks.workflowId, workflowId),
              inArray(workflowBlocks.id, Array.from(parentIds))
            )
          )
        for (const b of parentBlocks) {
          blocksById[b.id] = b
        }
      }

      const safeEdgeIds = edgesToRemove
        .filter((e: EdgeToRemove) => !isWorkflowBlockProtected(e.targetBlockId, blocksById))
        .map((e: EdgeToRemove) => e.id)

      if (safeEdgeIds.length === 0) {
        logger.info('All edges target protected blocks, skipping removal')
        return
      }

      await tx
        .delete(workflowEdges)
        .where(
          and(eq(workflowEdges.workflowId, workflowId), inArray(workflowEdges.id, safeEdgeIds))
        )

      applied.connectionsRemoved = safeEdgeIds.length
      logger.debug(`Batch removed ${safeEdgeIds.length} edges from workflow ${workflowId}`)
      break
    }

    case EDGES_OPERATIONS.BATCH_ADD_EDGES: {
      const { edges } = payload
      if (!Array.isArray(edges) || edges.length === 0) {
        logger.debug('No edges provided for batch add')
        return
      }

      logger.info(`Batch adding ${edges.length} edges to workflow ${workflowId}`)

      const candidates: EdgeAddCandidate[] = (edges as Array<Record<string, unknown>>).map((e) =>
        canonicalizeEdgeAddCandidate({
          id: e.id as string,
          source: e.source as string,
          target: e.target as string,
          sourceHandle: (e.sourceHandle as string | null) ?? null,
          targetHandle: (e.targetHandle as string | null) ?? null,
        })
      )

      const { safeEdges, droppedCounts, droppedDuplicates, droppedCyclic } =
        await filterEdgesForPersist(tx, workflowId, candidates)

      if (safeEdges.length < edges.length) {
        logger.info(`Dropped ${edges.length - safeEdges.length} invalid edge(s)`, {
          droppedCounts,
          droppedDuplicates,
          droppedCyclic,
        })
      }

      if (safeEdges.length === 0) {
        logger.info('All edges were invalid, duplicate, or would create a cycle, skipping add')
        return
      }

      const edgeValues = safeEdges.map((edge) => ({
        id: edge.id as string,
        workflowId,
        sourceBlockId: edge.source,
        targetBlockId: edge.target,
        sourceHandle: normalizeWorkflowEdgeSourceHandle(edge.sourceHandle),
        targetHandle: normalizeWorkflowEdgeTargetHandle(edge.targetHandle),
      }))

      await upsertWorkflowRows(tx, workflowEdges, workflowId, edgeValues, EDGE_UPSERT_SET)

      applied.connectionsAdded = safeEdges.length
      logger.debug(`Batch added ${safeEdges.length} edges to workflow ${workflowId}`)
      break
    }

    default:
      logger.warn(`Unknown edges operation: ${operation}`)
      throw new Error(`Unsupported edges operation: ${operation}`)
  }
}

async function handleSubflowOperationTx(
  tx: any,
  workflowId: string,
  operation: string,
  payload: any,
  applied: WorkflowEditCounts
): Promise<boolean> {
  switch (operation) {
    case SUBFLOW_OPERATIONS.UPDATE: {
      if (!payload.id || !payload.config) {
        throw new Error('Missing required fields for update subflow operation')
      }

      if (isWorkflowBlockProtected(payload.id, await loadLockBlocks(tx, workflowId))) {
        logger.info(
          `Skipping update of subflow ${payload.id} - it is locked or in a locked container`
        )
        return true
      }

      logger.debug(`Updating subflow ${payload.id} with config:`, payload.config)

      // Read-modify-write merge so partial config payloads never wipe other fields
      // (e.g. an iteration-only update from one client should not drop batchSize set by another)
      const existingSubflow = await tx
        .select({ config: workflowSubflows.config })
        .from(workflowSubflows)
        .where(
          and(eq(workflowSubflows.id, payload.id), eq(workflowSubflows.workflowId, workflowId))
        )
        .limit(1)

      const existingConfig = (existingSubflow[0]?.config as Record<string, unknown>) || {}
      const mergedConfig = { ...existingConfig, ...payload.config }

      const updateResult = await tx
        .update(workflowSubflows)
        .set({
          config: mergedConfig,
          updatedAt: new Date(),
        })
        .where(
          and(eq(workflowSubflows.id, payload.id), eq(workflowSubflows.workflowId, workflowId))
        )
        .returning({ id: workflowSubflows.id })

      if (updateResult.length === 0) {
        throw new Error(`Subflow ${payload.id} not found in workflow ${workflowId}`)
      }

      applied.blocksUpdated = 1
      logger.debug(`Successfully updated subflow ${payload.id} in database`)

      // Also update the corresponding block's data to keep UI in sync
      if (payload.type === 'loop') {
        const existingBlock = await tx
          .select({ data: workflowBlocks.data })
          .from(workflowBlocks)
          .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
          .limit(1)

        const existingData = (existingBlock[0]?.data as any) || {}

        const blockData: any = {
          ...existingData,
          count: payload.config.iterations ?? existingData.count ?? DEFAULT_LOOP_ITERATIONS,
          loopType: payload.config.loopType ?? existingData.loopType ?? 'for',
          type: 'subflowNode',
          width: existingData.width ?? 500,
          height: existingData.height ?? 300,
          collection:
            payload.config.forEachItems !== undefined
              ? payload.config.forEachItems
              : (existingData.collection ?? ''),
          whileCondition:
            payload.config.whileCondition !== undefined
              ? payload.config.whileCondition
              : (existingData.whileCondition ?? ''),
          doWhileCondition:
            payload.config.doWhileCondition !== undefined
              ? payload.config.doWhileCondition
              : (existingData.doWhileCondition ?? ''),
        }

        await tx
          .update(workflowBlocks)
          .set({
            data: blockData,
            updatedAt: new Date(),
          })
          .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
      } else if (payload.type === 'parallel') {
        const existingBlock = await tx
          .select({ data: workflowBlocks.data })
          .from(workflowBlocks)
          .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
          .limit(1)

        const existingData = (existingBlock[0]?.data as any) || {}

        const blockData: any = {
          ...existingData,
          type: 'subflowNode',
          width: existingData.width ?? 500,
          height: existingData.height ?? 300,
          count:
            payload.config.count !== undefined
              ? payload.config.count
              : (existingData.count ?? DEFAULT_PARALLEL_COUNT),
          parallelType:
            payload.config.parallelType !== undefined
              ? payload.config.parallelType
              : (existingData.parallelType ?? 'count'),
          collection:
            payload.config.distribution !== undefined
              ? payload.config.distribution
              : (existingData.collection ?? ''),
          batchSize:
            payload.config.batchSize !== undefined
              ? payload.config.batchSize
              : (existingData.batchSize ?? DEFAULT_PARALLEL_BATCH_SIZE),
        }

        await tx
          .update(workflowBlocks)
          .set({
            data: blockData,
            updatedAt: new Date(),
          })
          .where(and(eq(workflowBlocks.id, payload.id), eq(workflowBlocks.workflowId, workflowId)))
      }

      return false
    }

    default:
      logger.warn(`Unknown subflow operation: ${operation}`)
      throw new Error(`Unsupported subflow operation: ${operation}`)
  }
}

/** Every block in the workflow by id, for the locked-container check subblock writes need. */
async function loadSubblockUpdateBlocks(tx: DbOrTx, workflowId: string) {
  const allBlocks = await tx
    .select({
      id: workflowBlocks.id,
      type: workflowBlocks.type,
      subBlocks: workflowBlocks.subBlocks,
      locked: workflowBlocks.locked,
      data: workflowBlocks.data,
    })
    .from(workflowBlocks)
    .where(eq(workflowBlocks.workflowId, workflowId))
  return Object.fromEntries(allBlocks.map((block) => [block.id, block]))
}

/**
 * The block a subblock write targets, rejecting one that is missing, locked, or in a locked
 * container.
 */
function getWritableSubblockUpdateBlock(
  blocksById: Awaited<ReturnType<typeof loadSubblockUpdateBlocks>>,
  blockId: string
) {
  const block = blocksById[blockId]
  if (!block) {
    throw new Error(`Block ${blockId} not found`)
  }
  if (isWorkflowBlockProtected(blockId, blocksById)) {
    throw new Error(`Block ${blockId} is locked or inside a locked container`)
  }
  return block
}

/** Applies targeted subblock value updates without replacing the workflow state. */
async function handleSubblockOperationTx(
  tx: any,
  workflowId: string,
  operation: string,
  payload: any,
  applied: WorkflowEditCounts
) {
  switch (operation) {
    case SUBBLOCK_OPERATIONS.BATCH_UPDATE: {
      const updates = payload.updates
      if (!Array.isArray(updates) || updates.length === 0) {
        return
      }

      const blocksById = await loadSubblockUpdateBlocks(tx, workflowId)
      const changedBlockIds = new Set<string>()

      for (const update of updates) {
        const { blockId, subblockId, value, expectedValue } = update
        if (!blockId || !subblockId) {
          throw new Error('Missing required fields for subblock batch update')
        }

        const block = getWritableSubblockUpdateBlock(blocksById, blockId)

        const subBlocks = { ...((block.subBlocks as Record<string, any>) || {}) }
        const currentSubBlock = subBlocks[subblockId]
        const currentValue = currentSubBlock?.value
        /** JSONB can reorder object keys; changed values and array order must still conflict. */
        if (expectedValue !== undefined && !isDeepStrictEqual(currentValue, expectedValue)) {
          throw new Error(`Subblock ${blockId}.${subblockId} changed since replacement was planned`)
        }

        subBlocks[subblockId] = currentSubBlock
          ? { ...currentSubBlock, value }
          : { id: subblockId, type: 'unknown', value }

        blocksById[blockId] = { ...block, subBlocks }
        changedBlockIds.add(blockId)
      }

      for (const blockId of changedBlockIds) {
        await tx
          .update(workflowBlocks)
          .set({
            subBlocks: sealBlockSubBlocks(blocksById[blockId].type, blocksById[blockId].subBlocks),
            updatedAt: new Date(),
          })
          .where(and(eq(workflowBlocks.id, blockId), eq(workflowBlocks.workflowId, workflowId)))
      }

      applied.fieldsUpdated = updates.length
      logger.debug(`Batch updated ${updates.length} subblocks for workflow ${workflowId}`)
      break
    }

    case SUBBLOCK_OPERATIONS.UPDATE_WITH_CANONICAL_MODES: {
      const { blockId, subblockId, value, canonicalModes } = payload
      if (!blockId || !subblockId || !canonicalModes) {
        throw new Error('Missing required fields for subblock update with canonical modes')
      }

      const blocksById = await loadSubblockUpdateBlocks(tx, workflowId)
      const block = getWritableSubblockUpdateBlock(blocksById, blockId)

      const subBlocks = {
        ...((block.subBlocks as Record<string, Record<string, unknown>> | null) || {}),
      }
      const currentSubBlock = subBlocks[subblockId]
      subBlocks[subblockId] = currentSubBlock
        ? { ...currentSubBlock, value }
        : { id: subblockId, type: 'unknown', value }

      await tx
        .update(workflowBlocks)
        .set({
          subBlocks: sealBlockSubBlocks(block.type, subBlocks),
          data: { ...((block.data as Record<string, unknown>) || {}), canonicalModes },
          updatedAt: new Date(),
        })
        .where(and(eq(workflowBlocks.id, blockId), eq(workflowBlocks.workflowId, workflowId)))

      applied.fieldsUpdated = 1
      logger.debug(`Updated subblock ${blockId}.${subblockId} with canonical modes`)
      break
    }

    default:
      logger.warn(`Unknown subblock operation: ${operation}`)
      throw new Error(`Unsupported subblock operation: ${operation}`)
  }
}

/** Applies variable operations to the `workflow.variables` JSON field. */
async function handleVariableOperationTx(
  tx: any,
  workflowId: string,
  operation: string,
  payload: any,
  applied: WorkflowEditCounts
) {
  const workflowData = await tx
    .select({ variables: workflow.variables })
    .from(workflow)
    .where(eq(workflow.id, workflowId))
    .limit(1)

  if (workflowData.length === 0) {
    throw new Error(`Workflow ${workflowId} not found`)
  }

  const currentVariables = (workflowData[0].variables as Record<string, any>) || {}

  switch (operation) {
    case VARIABLE_OPERATIONS.ADD: {
      if (!payload.id || !payload.name || payload.type === undefined) {
        throw new Error('Missing required fields for add variable operation')
      }

      const updatedVariables = {
        ...currentVariables,
        [payload.id]: {
          id: payload.id,
          workflowId,
          name: payload.name,
          type: payload.type,
          value: payload.value || '',
        },
      }

      await tx
        .update(workflow)
        .set({
          variables: updatedVariables,
          updatedAt: new Date(),
        })
        .where(eq(workflow.id, workflowId))

      applied.variablesAdded = 1
      logger.debug(`Added variable ${payload.id} (${payload.name}) to workflow ${workflowId}`)
      break
    }

    case VARIABLE_OPERATIONS.REMOVE: {
      if (!payload.variableId) {
        throw new Error('Missing variable ID for remove operation')
      }

      const { [payload.variableId]: _, ...updatedVariables } = currentVariables

      await tx
        .update(workflow)
        .set({
          variables: updatedVariables,
          updatedAt: new Date(),
        })
        .where(eq(workflow.id, workflowId))
      await pruneWorkflowSourceMeta(tx, workflowId, {
        variables: (id) => id !== payload.variableId,
      })

      if (Object.hasOwn(currentVariables, payload.variableId)) applied.variablesRemoved = 1
      logger.debug(`Removed variable ${payload.variableId} from workflow ${workflowId}`)
      break
    }

    default:
      logger.warn(`Unknown variable operation: ${operation}`)
      throw new Error(`Unsupported variable operation: ${operation}`)
  }
}

/** Replaces the complete workflow state; resolves whether clients must re-sync from the server. */
async function handleWorkflowOperationTx(
  tx: any,
  workflowId: string,
  operation: string,
  payload: any,
  applied: WorkflowEditCounts
): Promise<boolean> {
  switch (operation) {
    case WORKFLOW_OPERATIONS.REPLACE_STATE: {
      if (!payload.state) {
        throw new Error('Missing state for replace-state operation')
      }

      const { blocks, edges, loops, parallels } = payload.state

      logger.info(`Replacing workflow state for ${workflowId}`, {
        blockCount: Object.keys(blocks || {}).length,
        edgeCount: (edges || []).length,
        loopCount: Object.keys(loops || {}).length,
        parallelCount: Object.keys(parallels || {}).length,
      })

      type BlockRow = typeof workflowBlocks.$inferInsert
      const [storedBlocks, storedEdges, storedSubflows]: [
        BlockRow[],
        (typeof workflowEdges.$inferSelect)[],
        (typeof workflowSubflows.$inferSelect)[],
      ] = await Promise.all([
        tx.select().from(workflowBlocks).where(eq(workflowBlocks.workflowId, workflowId)),
        tx.select().from(workflowEdges).where(eq(workflowEdges.workflowId, workflowId)),
        tx.select().from(workflowSubflows).where(eq(workflowSubflows.workflowId, workflowId)),
      ])

      const incomingBlocks: BlockRow[] = Object.values(blocks || {}).map((block: any) => ({
        id: block.id,
        workflowId,
        type: block.type,
        name: block.name,
        positionX: String(block.position.x),
        positionY: String(block.position.y),
        errorEnabled: block.errorEnabled ?? false,
        retry: block.retry ?? null,
        data: block.data || {},
        subBlocks: block.subBlocks || {},
        outputs: block.outputs || {},
        enabled: block.enabled ?? true,
        horizontalHandles: block.horizontalHandles ?? true,
        advancedMode: block.advancedMode ?? false,
        triggerMode: block.triggerMode ?? false,
        height: String(block.height || 0),
      }))
      const incomingEdges: EdgeAddCandidate[] = (
        (edges || []) as Array<Record<string, unknown>>
      ).map((edge) => ({
        id: edge.id as string,
        source: edge.source as string,
        target: edge.target as string,
        sourceHandle: (edge.sourceHandle as string | null) ?? null,
        targetHandle: (edge.targetHandle as string | null) ?? null,
      }))

      const merged = preserveProtectedWorkflowBlocks(
        {
          blocks: Object.fromEntries(storedBlocks.map((row) => [row.id, row])),
          edges: storedEdges.map((row) => ({ id: row.id, ...toEdgeHandles(row) })),
        },
        {
          blocks: Object.fromEntries(incomingBlocks.map((row) => [row.id, row])),
          edges: incomingEdges,
        }
      )

      await tx.delete(workflowBlocks).where(eq(workflowBlocks.workflowId, workflowId))

      await tx.delete(workflowSubflows).where(eq(workflowSubflows.workflowId, workflowId))

      /** Protected blocks are carried over as read (plaintext), so every row is sealed here. */
      const blockValues = Object.values(merged.blocks).map((row) => ({
        ...row,
        subBlocks: sealBlockSubBlocks(row.type, row.subBlocks),
      }))
      if (blockValues.length > 0) {
        await tx.insert(workflowBlocks).values(blockValues)
      }
      await pruneWorkflowSourceMeta(tx, workflowId, {
        blocks: (id) => Object.hasOwn(merged.blocks, id),
      })

      if (merged.edges.length > 0) {
        const canonicalEdges = merged.edges.map(canonicalizeEdgeAddCandidate)
        const uniqueEdges = filterUniqueWorkflowEdges(canonicalEdges, [])
        const edgeValues = uniqueEdges.map((edge) => ({
          id: edge.id,
          workflowId,
          sourceBlockId: edge.source,
          targetBlockId: edge.target,
          sourceHandle: edge.sourceHandle ?? null,
          targetHandle: edge.targetHandle ?? null,
        }))

        if (uniqueEdges.length < merged.edges.length) {
          logger.info(`Dropped ${merged.edges.length - uniqueEdges.length} duplicate edge(s)`, {
            operation: WORKFLOW_OPERATIONS.REPLACE_STATE,
          })
        }

        if (edgeValues.length > 0) {
          await tx.insert(workflowEdges).values(edgeValues)
        }
      }

      const incomingSubflows = [
        ...Object.entries(loops || {}).map(([id, config]) => ({
          id,
          workflowId,
          type: 'loop',
          config,
        })),
        ...Object.entries(parallels || {}).map(([id, config]) => ({
          id,
          workflowId,
          type: 'parallel',
          config,
        })),
      ]
      const subflowValues = Object.values({
        ...Object.fromEntries(
          incomingSubflows.filter(({ id }) => merged.blocks[id]).map((row) => [row.id, row])
        ),
        ...Object.fromEntries(
          storedSubflows.filter(({ id }) => merged.keptBlockIds.has(id)).map((row) => [row.id, row])
        ),
      })
      if (subflowValues.length > 0) {
        await tx.insert(workflowSubflows).values(subflowValues)
      }

      applied.graphReplacements = 1
      logger.info(`Successfully replaced workflow state for ${workflowId}`)
      // A graph holding locked blocks may have been kept over the payload; comparing the
      // stored rows against it field by field is not worth the precision, so re-sync.
      return (
        storedBlocks.some((row) => row.locked) ||
        Object.values((blocks || {}) as Record<string, { locked?: unknown }>).some(
          (block) => block.locked
        )
      )
    }

    default:
      logger.warn(`Unknown workflow operation: ${operation}`)
      throw new Error(`Unsupported workflow operation: ${operation}`)
  }
}
