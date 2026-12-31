import {
  db,
  runOutsideTransactionContext,
  workflow,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
} from '@sim/db'
import { credential } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getActiveWorkflowContext } from '@sim/platform-authz/workflow'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import {
  loadWorkflowFromNormalizedTablesRaw,
  loadWorkflowsFromNormalizedTablesRaw,
  persistMigratedBlocks,
  type RawNormalizedWorkflow,
} from '@sim/workflow-persistence/load'
import { saveWorkflowToNormalizedTables as saveWorkflowToNormalizedTablesRaw } from '@sim/workflow-persistence/save'
import type { DbOrTx, NormalizedWorkflowData } from '@sim/workflow-persistence/types'
import type { BlockState, Loop, Parallel, WorkflowState } from '@sim/workflow-types/workflow'
import {
  collectErrorSourceBlockIds,
  detachParentCycles,
  normalizeWorkflowEdgeHandles,
} from '@sim/workflow-types/workflow'
import type { Edge } from '@xyflow/react'
import type { InferSelectModel } from 'drizzle-orm'
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'
import { releaseWebhookPathClaims } from '@/lib/webhooks/path-claims'
import { remapConditionBlockIds, remapConditionEdgeHandle } from '@/lib/workflows/condition-ids'
import { isDynamicHandleSubblock } from '@/lib/workflows/dynamic-handle-topology'
import {
  backfillCanonicalModes,
  migrateCanonicalModeIds,
  migrateSubblockIds,
} from '@/lib/workflows/migrations/subblock-migrations'
import { backfillWhatsAppInteractiveType } from '@/lib/workflows/migrations/whatsapp-interactive-type'
import {
  assertNoWithheldBlockType,
  type WorkflowPersistGovernance,
} from '@/lib/workflows/persistence/block-access-guard'
import { supersedeInFlightDeploymentOperations } from '@/lib/workflows/persistence/deployment-operations'
import { sanitizeAgentToolsInBlocks } from '@/lib/workflows/sanitization/validation'

const logger = createLogger('WorkflowDBHelpers')

export type { DbOrTx, NormalizedWorkflowData } from '@sim/workflow-persistence/types'

export type WorkflowDeploymentVersion = InferSelectModel<typeof workflowDeploymentVersion>

export class NoActiveDeploymentError extends Error {
  constructor(workflowId: string) {
    super(`Workflow ${workflowId} has no active deployment`)
    this.name = 'NoActiveDeploymentError'
  }
}

function hasReturnedRows(result: unknown): boolean {
  if (Array.isArray(result)) return result.length > 0

  if (result && typeof result === 'object') {
    const rows = 'rows' in result ? result.rows : undefined
    if (Array.isArray(rows)) return rows.length > 0
  }

  return Boolean(result)
}

async function lockWorkflowForUpdate(tx: DbOrTx, workflowId: string): Promise<boolean> {
  const query = tx.select({ id: workflow.id }).from(workflow).where(eq(workflow.id, workflowId))

  if ('limit' in query && typeof query.limit === 'function') {
    const limited = query.limit(1)
    const rows =
      'for' in limited && typeof limited.for === 'function'
        ? await limited.for('update')
        : await limited
    return hasReturnedRows(rows)
  }

  const rows = await query

  return hasReturnedRows(rows)
}

export interface WorkflowDeploymentVersionResponse {
  id: string
  version: number
  name?: string | null
  description?: string | null
  isActive: boolean
  createdAt: string
  createdBy?: string | null
  deployedBy?: string | null
  latestOperationStatus?: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded' | null
}

export interface DeployedWorkflowData extends NormalizedWorkflowData {
  deploymentVersionId: string
  variables?: Record<string, unknown>
  /**
   * Whether the version's snapshot recorded its variables. Versions deployed before
   * deployments snapshotted variables did not, and `variables` defaults to `{}` for them.
   */
  variablesSnapshotted?: boolean
}

/**
 * The variables an unpinned queued deployed run (async API, schedule, webhook) executes with:
 * the deployed version's own, or the workflow's saved variables for a version deployed before
 * deployments snapshotted them, which is what those runs have always used for such a version.
 * A run pinned to a version reads that version's variables directly instead.
 */
export function resolveDeployedRunVariables(
  deployedState: DeployedWorkflowData,
  savedVariables: unknown
): Record<string, unknown> {
  if (deployedState.variablesSnapshotted) return deployedState.variables ?? {}
  return toRecord(savedVariables)
}

/**
 * Whether the active deployment of `workflowId` contains `blockId`. Answered by
 * the database so the (often hundreds of KB) deployed state never leaves it.
 */
export async function blockExistsInDeployment(
  workflowId: string,
  blockId: string
): Promise<boolean> {
  try {
    const [result] = await db
      .select({
        // sealed-json-sql: a structural type check, never a value
        exists: sql<boolean>`json_typeof(${workflowDeploymentVersion.state} -> 'blocks' -> ${blockId}) = 'object'`,
      })
      .from(workflowDeploymentVersion)
      .where(
        and(
          eq(workflowDeploymentVersion.workflowId, workflowId),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
      .limit(1)

    return result?.exists === true
  } catch (error) {
    logger.error(`Error checking block ${blockId} in deployment for workflow ${workflowId}:`, error)
    return false
  }
}

const DEPLOYED_STATE_CACHE_MAX_ENTRIES = 500
const DEPLOYED_STATE_CACHE_TTL_MS = 5 * 60 * 1000

/**
 * Caches post-migration deployed state by the immutable `deploymentVersionId`, so
 * a redeploy/rollback (which changes the active id) self-invalidates. The TTL is
 * absolute on purpose — it bounds the one non-immutable part, the live credential
 * remap in `applyBlockMigrations` — so credential changes still propagate.
 */
const deployedStateCache = new LRUCache<
  string,
  { workflowId: string; state: DeployedWorkflowData }
>({
  max: DEPLOYED_STATE_CACHE_MAX_ENTRIES,
  ttl: DEPLOYED_STATE_CACHE_TTL_MS,
})

/**
 * The active version id each workflow last resolved to, so the active-version
 * read can ask Postgres to withhold a `state` this process already holds. Only
 * {@link loadDeployedWorkflowState} writes it: a by-id read of an older version
 * (an execution or webhook admitted before a cutover) must not repoint it away
 * from the active one. Only a hint: a stale or evicted entry costs a re-read,
 * never a wrong answer.
 */
const cachedVersionByWorkflow = new LRUCache<string, string>({
  max: DEPLOYED_STATE_CACHE_MAX_ENTRIES,
  ttl: DEPLOYED_STATE_CACHE_TTL_MS,
})

function getCachedDeploymentState(
  workflowId: string,
  deploymentVersionId: string
): DeployedWorkflowData | undefined {
  const cached = deployedStateCache.get(deploymentVersionId)
  return cached?.workflowId === workflowId ? structuredClone(cached.state) : undefined
}

/** Evicts one deployed-state entry, or clears the cache when no id is given. */
export function invalidateDeployedStateCache(deploymentVersionId?: string): void {
  if (deploymentVersionId) {
    deployedStateCache.delete(deploymentVersionId)
    return
  }
  deployedStateCache.clear()
  cachedVersionByWorkflow.clear()
}

/**
 * Deliberately module-private: it queries the global pool, so calling it inside
 * a transaction callback is the nested checkout `packages/db/tx-tripwire.ts`
 * throws on. Keeping it unexported is what stops a future caller reaching for it
 * from somewhere that already holds a connection — the same reasoning that made
 * `materializeDeploymentState` take a `workspaceId` instead of resolving one.
 */
async function resolveWorkspaceId(workflowId: string, provided?: string): Promise<string> {
  if (provided) return provided
  const workflowContext = await getActiveWorkflowContext(workflowId)
  if (!workflowContext?.workspaceId) {
    throw new Error(`Workflow ${workflowId} has no workspace`)
  }
  return workflowContext.workspaceId
}

interface DeploymentStateRow {
  id: string
  state: unknown
}

/**
 * Projects a deployment version's frozen jsonb into the shape change detection
 * compares against.
 *
 * Exported because both sides of "needs redeploy" must be materialized the same
 * way. The client asks through `/api/workflows/[id]/deployed`; the server asks
 * through `checkNeedsRedeployment`. When only one of them ran the migrations,
 * the handle canonicalization and the `errorEnabled` backfill below, the two
 * surfaces answered the same question differently for the same workflow.
 */
/**
 * `workspaceId` is required rather than resolved here on purpose. Resolving it
 * means `getActiveWorkflowContext`, which queries the global pool, and
 * `checkNeedsRedeployment` calls this from inside a REPEATABLE READ transaction
 * that already holds a pooled connection — the nested checkout
 * `packages/db/tx-tripwire.ts` exists to catch. Taking the id as an argument
 * makes the violation unrepresentable rather than merely avoided.
 */
export async function materializeDeploymentState(
  workflowId: string,
  version: DeploymentStateRow,
  workspaceId: string,
  executor?: DbOrTx,
  options: { cache?: boolean } = {}
): Promise<DeployedWorkflowData> {
  const cached =
    options.cache === false ? undefined : getCachedDeploymentState(workflowId, version.id)
  if (cached) return cached

  const state = version.state as WorkflowState & { variables?: Record<string, unknown> }

  const { blocks: migratedBlocks } = await applyBlockMigrations(
    state.blocks || {},
    readCredentialIdsByAccount(executor ?? db, workspaceId)
  )
  /*
   * Read straight out of the version's jsonb blob, so unlike every path that
   * goes through `loadWorkflowFromNormalizedTables` these handles were never
   * canonicalized. Change detection diffs this against a normalized live state,
   * so a snapshot holding a side-anchored id would report every edge as
   * added-and-removed and pin the workflow to "needs redeploy" forever.
   */
  const edges = normalizeWorkflowEdgeHandles(state.edges)

  /**
   * An error edge means the error output is on. Every version before the toggle
   * drew that port unconditionally, so a snapshot with such an edge was taken
   * from a block that had the output — and the migration backfilling the flag
   * only reaches the live tables, never a version's frozen jsonb. Without this
   * the deployed side reads `false` against a live `true` and every workflow
   * deployed before the toggle asks to be redeployed once. This backfills only
   * the deployed side, so change detection must apply `resolveEffectiveErrorEnabled`
   * to the live side too — reading the raw flag there compares a block against
   * itself forever. Same rule the block renderers apply; none may read the flag alone.
   */
  const errorSourceBlockIds = collectErrorSourceBlockIds(edges)
  const blocks: DeployedWorkflowData['blocks'] = {}
  for (const [blockId, block] of Object.entries(migratedBlocks)) {
    blocks[blockId] =
      block.errorEnabled || !errorSourceBlockIds.has(blockId)
        ? block
        : { ...block, errorEnabled: true }
  }

  const deployedState: DeployedWorkflowData = {
    blocks,
    edges,
    loops: withHeldNodes(state.loops, blocks),
    parallels: withHeldNodes(state.parallels, blocks),
    variables: state.variables || {},
    variablesSnapshotted: state.variables != null,
    isFromNormalizedTables: false,
    deploymentVersionId: version.id,
  }

  if (options.cache === false) return deployedState
  /** The cached entry is shared, so each caller gets its own copy. */
  deployedStateCache.set(version.id, { workflowId, state: deployedState })
  return structuredClone(deployedState)
}

/**
 * Loads the active deployment's materialized state. The `state` blob (often tens
 * of KB) leaves Postgres only when this process has no cached materialization
 * of the active version: the read withholds it for the version id cached for
 * this workflow, so a hit and a miss both cost one round trip.
 */
export async function loadDeployedWorkflowState(
  workflowId: string,
  providedWorkspaceId?: string
): Promise<DeployedWorkflowData> {
  try {
    const cachedVersionId = cachedVersionByWorkflow.get(workflowId)
    const [active] = await db
      .select({
        id: workflowDeploymentVersion.id,
        state: cachedVersionId
          ? sql`CASE WHEN ${workflowDeploymentVersion.id} = ${cachedVersionId} THEN NULL ELSE ${workflowDeploymentVersion.state} END`.mapWith(
              workflowDeploymentVersion.state
            )
          : workflowDeploymentVersion.state,
      })
      .from(workflowDeploymentVersion)
      .where(
        and(
          eq(workflowDeploymentVersion.workflowId, workflowId),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
      .orderBy(desc(workflowDeploymentVersion.createdAt))
      .limit(1)

    if (!active) {
      throw new NoActiveDeploymentError(workflowId)
    }

    /** Postgres withheld the state this process already caches for the active version. */
    const withheld = active.id === cachedVersionId && active.state == null
    if (!withheld && !active.state) throw new NoActiveDeploymentError(workflowId)
    const deployedState = withheld
      ? // Served from the cache, or re-read by id if the entry was evicted since the hint.
        await loadWorkflowDeploymentVersionState(workflowId, active.id, providedWorkspaceId)
      : await materializeDeploymentState(
          workflowId,
          active,
          await resolveWorkspaceId(workflowId, providedWorkspaceId)
        )
    cachedVersionByWorkflow.set(workflowId, active.id)
    return deployedState
  } catch (error) {
    // An undeployed workflow is an outcome each caller handles, not a load failure.
    if (!(error instanceof NoActiveDeploymentError)) {
      logger.error(`Error loading deployed workflow state ${workflowId}:`, error)
    }
    throw error
  }
}

/**
 * Loads an immutable deployment snapshot by ID for work admitted before a later cutover.
 * A cached materialization of this workflow's version (the same entry
 * {@link materializeDeploymentState} serves) is returned without reading the row again.
 */
export async function loadWorkflowDeploymentVersionState(
  workflowId: string,
  deploymentVersionId: string,
  providedWorkspaceId?: string
): Promise<DeployedWorkflowData> {
  const cached = getCachedDeploymentState(workflowId, deploymentVersionId)
  if (cached) return cached

  const [version] = await db
    .select({
      id: workflowDeploymentVersion.id,
      state: workflowDeploymentVersion.state,
    })
    .from(workflowDeploymentVersion)
    .where(
      and(
        eq(workflowDeploymentVersion.workflowId, workflowId),
        eq(workflowDeploymentVersion.id, deploymentVersionId)
      )
    )
    .limit(1)

  if (!version?.state) {
    throw new Error(`Deployment ${deploymentVersionId} was not found for workflow ${workflowId}`)
  }

  return materializeDeploymentState(
    workflowId,
    version,
    await resolveWorkspaceId(workflowId, providedWorkspaceId)
  )
}

/**
 * The credential id of each legacy account id that has one in the workflow's workspace: the one
 * database read the block migrations make.
 */
type CredentialIdsByAccount = (accountIds: string[]) => Promise<Map<string, string>>

/** {@link CredentialIdsByAccount} that queries `credential` on every call. */
function readCredentialIdsByAccount(executor: DbOrTx, workspaceId: string): CredentialIdsByAccount {
  return async (accountIds) => {
    const rows = await executor
      .select({ id: credential.id, accountId: credential.accountId })
      .from(credential)
      .where(
        and(inArray(credential.accountId, accountIds), eq(credential.workspaceId, workspaceId))
      )
    const byAccount = new Map<string, string>()
    for (const row of rows) if (row.accountId) byAccount.set(row.accountId, row.id)
    return byAccount
  }
}

/**
 * {@link CredentialIdsByAccount} for many workflows of one workspace: one query for the legacy ids
 * every workflow's stored blocks hold, then a query only for an id a migration surfaces that the
 * prefetch did not ask about.
 */
async function prefetchCredentialIdsByAccount(
  executor: DbOrTx,
  workspaceId: string,
  blockSets: Iterable<Record<string, BlockState>>
): Promise<CredentialIdsByAccount> {
  const read = readCredentialIdsByAccount(executor, workspaceId)
  const asked = new Set<string>()
  for (const blocks of blockSets) for (const id of legacyCredentialIds(blocks)) asked.add(id)
  const byAccount = asked.size > 0 ? await read([...asked]) : new Map<string, string>()
  return async (accountIds) => {
    const missing = accountIds.filter((id) => !asked.has(id))
    if (missing.length > 0) {
      for (const id of missing) asked.add(id)
      for (const [accountId, id] of await read(missing)) byAccount.set(accountId, id)
    }
    return byAccount
  }
}

interface MigrationContext {
  blocks: Record<string, BlockState>
  credentialIdsByAccount: CredentialIdsByAccount
  migrated: boolean
}

type BlockMigration = (ctx: MigrationContext) => MigrationContext | Promise<MigrationContext>

function createMigrationPipeline(migrations: BlockMigration[]) {
  return async (
    blocks: Record<string, BlockState>,
    credentialIdsByAccount: CredentialIdsByAccount
  ): Promise<{ blocks: Record<string, BlockState>; migrated: boolean }> => {
    let ctx: MigrationContext = { blocks, credentialIdsByAccount, migrated: false }
    for (const migration of migrations) {
      ctx = await migration(ctx)
    }
    return { blocks: ctx.blocks, migrated: ctx.migrated }
  }
}

const applyBlockMigrations = createMigrationPipeline([
  (ctx) => {
    const { blocks } = sanitizeAgentToolsInBlocks(ctx.blocks)
    return { ...ctx, blocks }
  },

  (ctx) => ({
    ...ctx,
    blocks: migrateAgentBlocksToMessagesFormat(ctx.blocks),
  }),

  (ctx) => {
    const { blocks, migrated } = migrateSubblockIds(ctx.blocks)
    return { ...ctx, blocks, migrated: ctx.migrated || migrated }
  },

  (ctx) => {
    const { blocks, migrated } = backfillWhatsAppInteractiveType(ctx.blocks)
    return { ...ctx, blocks, migrated: ctx.migrated || migrated }
  },

  async (ctx) => {
    const { blocks, migrated } = await migrateCredentialIds(ctx.blocks, ctx.credentialIdsByAccount)
    return { ...ctx, blocks, migrated: ctx.migrated || migrated }
  },

  (ctx) => {
    const { blocks, migrated } = migrateCanonicalModeIds(ctx.blocks)
    return { ...ctx, blocks, migrated: ctx.migrated || migrated }
  },

  (ctx) => {
    const { blocks, migrated } = backfillCanonicalModes(ctx.blocks)
    return { ...ctx, blocks, migrated: ctx.migrated || migrated }
  },

  (ctx) => {
    const { blocks, detachedIds } = detachParentCycles(ctx.blocks)
    return { ...ctx, blocks, migrated: ctx.migrated || detachedIds.length > 0 }
  },
])

/**
 * Migrates agent blocks from old format (systemPrompt/userPrompt) to new format (messages array)
 */
export function migrateAgentBlocksToMessagesFormat(
  blocks: Record<string, BlockState>
): Record<string, BlockState> {
  return Object.fromEntries(
    Object.entries(blocks).map(([id, block]) => {
      if (block.type === 'agent') {
        const systemPrompt = block.subBlocks.systemPrompt?.value
        const userPrompt = block.subBlocks.userPrompt?.value
        const messages = block.subBlocks.messages?.value

        if ((systemPrompt || userPrompt) && !messages) {
          const newMessages: Array<{ role: string; content: string }> = []

          if (systemPrompt) {
            newMessages.push({
              role: 'system',
              content: typeof systemPrompt === 'string' ? systemPrompt : String(systemPrompt),
            })
          }

          if (userPrompt) {
            let userContent = userPrompt

            if (typeof userContent === 'object' && userContent !== null) {
              if ('input' in userContent) {
                userContent = (userContent as any).input
              } else {
                userContent = JSON.stringify(userContent)
              }
            }

            newMessages.push({
              role: 'user',
              content: String(userContent),
            })
          }

          return [
            id,
            {
              ...block,
              subBlocks: {
                ...block.subBlocks,
                messages: {
                  id: 'messages',
                  type: 'messages-input',
                  value: newMessages,
                },
              },
            },
          ]
        }
      }
      return [id, block]
    })
  )
}

export const CREDENTIAL_SUBBLOCK_IDS = new Set([
  'credential',
  'manualCredential',
  'triggerCredentials',
  'customBotCredential',
  'manualBotCredential',
  'appCredential',
])

/** Credential values in `blocks` that are not `cred_` ids: legacy account ids to remap. */
function legacyCredentialIds(blocks: Record<string, BlockState>): Set<string> {
  const potentialLegacyIds = new Set<string>()

  for (const block of Object.values(blocks)) {
    for (const [subBlockId, subBlock] of Object.entries(block.subBlocks || {})) {
      if (!subBlock || typeof subBlock !== 'object') continue
      const value = (subBlock as { value?: unknown }).value
      if (
        CREDENTIAL_SUBBLOCK_IDS.has(subBlockId) &&
        typeof value === 'string' &&
        value &&
        !value.startsWith('cred_')
      ) {
        potentialLegacyIds.add(value)
      }

      if (subBlockId === 'tools' && Array.isArray(value)) {
        for (const tool of value) {
          const credParam = tool?.params?.credential
          if (typeof credParam === 'string' && credParam && !credParam.startsWith('cred_')) {
            potentialLegacyIds.add(credParam)
          }
        }
      }
    }
  }

  return potentialLegacyIds
}

async function migrateCredentialIds(
  blocks: Record<string, BlockState>,
  credentialIdsByAccount: CredentialIdsByAccount
): Promise<{ blocks: Record<string, BlockState>; migrated: boolean }> {
  const potentialLegacyIds = legacyCredentialIds(blocks)
  if (potentialLegacyIds.size === 0) {
    return { blocks, migrated: false }
  }

  const accountToCredential = await credentialIdsByAccount([...potentialLegacyIds])
  if (accountToCredential.size === 0) {
    return { blocks, migrated: false }
  }

  const migratedBlocks = Object.fromEntries(
    Object.entries(blocks).map(([blockId, block]) => {
      let blockChanged = false
      const newSubBlocks = { ...block.subBlocks }

      for (const [subBlockId, subBlock] of Object.entries(newSubBlocks)) {
        if (CREDENTIAL_SUBBLOCK_IDS.has(subBlockId) && typeof subBlock.value === 'string') {
          const newId = accountToCredential.get(subBlock.value)
          if (newId) {
            newSubBlocks[subBlockId] = { ...subBlock, value: newId }
            blockChanged = true
          }
        }

        if (subBlockId === 'tools' && Array.isArray(subBlock.value)) {
          let toolsChanged = false
          const newTools = (subBlock.value as any[]).map((tool: any) => {
            const credParam = tool?.params?.credential
            if (typeof credParam === 'string') {
              const newId = accountToCredential.get(credParam)
              if (newId) {
                toolsChanged = true
                return { ...tool, params: { ...tool.params, credential: newId } }
              }
            }
            return tool
          })
          if (toolsChanged) {
            newSubBlocks[subBlockId] = { ...subBlock, value: newTools as any }
            blockChanged = true
          }
        }
      }

      return [blockId, blockChanged ? { ...block, subBlocks: newSubBlocks } : block]
    })
  )

  const anyBlockChanged = Object.keys(migratedBlocks).some(
    (id) => migratedBlocks[id] !== blocks[id]
  )

  return { blocks: migratedBlocks, migrated: anyBlockChanged }
}

/**
 * Load workflow from normalized tables and apply all block migrations
 * (credential ID rewrites, agent message migration, subblock ID migrations,
 * WhatsApp interactive-type backfill, canonical-mode backfill, tool
 * sanitization). An existing blockless workflow returns an explicit empty
 * graph; null is reserved for a missing workflow or a failed load.
 */
export async function loadWorkflowFromNormalizedTables(
  workflowId: string,
  externalTx?: DbOrTx
): Promise<NormalizedWorkflowData | null> {
  const raw = await loadWorkflowFromNormalizedTablesRaw(workflowId, externalTx)
  if (!raw) return null
  return fromRawNormalized(workflowId, raw, externalTx ?? db)
}

/**
 * {@link loadWorkflowFromNormalizedTables} for many workflows of one workspace, by workflow id; a
 * workflow not in `workspaceId` is left out.
 */
export async function loadWorkflowsFromNormalizedTables(
  workflowIds: readonly string[],
  workspaceId: string,
  externalTx?: DbOrTx
): Promise<Map<string, NormalizedWorkflowData>> {
  const executor = externalTx ?? db
  const raws = await loadWorkflowsFromNormalizedTablesRaw(workflowIds, workspaceId, executor)
  const credentialIdsByAccount = await prefetchCredentialIdsByAccount(
    executor,
    workspaceId,
    [...raws.values()].map((raw) => raw.blocks)
  )
  const loaded = new Map<string, NormalizedWorkflowData>()
  for (const [workflowId, raw] of raws) {
    loaded.set(workflowId, await migrateRawNormalized(workflowId, raw, credentialIdsByAccount))
  }
  return loaded
}

/**
 * A raw normalized load with every block migration applied, as
 * {@link loadWorkflowFromNormalizedTables} returns it: for a caller that already
 * holds the raw graph (read under a row lock) and must not read it twice. Tool
 * sanitization rewrites agent tool values on `raw`'s blocks in place.
 */
export async function fromRawNormalized(
  workflowId: string,
  raw: RawNormalizedWorkflow,
  executor: DbOrTx
): Promise<NormalizedWorkflowData> {
  return migrateRawNormalized(
    workflowId,
    raw,
    readCredentialIdsByAccount(executor, raw.workspaceId)
  )
}

/**
 * `containers` listing only the blocks they still hold. Blocks own the relation through `parentId`;
 * the stored list is a copy the block migrations do not rewrite, so it can name a block they moved
 * out.
 */
function withHeldNodes<C extends { nodes: string[] }>(
  containers: Record<string, C> | undefined,
  blocks: Record<string, BlockState>
): Record<string, C> {
  return Object.fromEntries(
    Object.entries(containers ?? {}).map(([id, container]) => [
      id,
      {
        ...container,
        nodes: (container.nodes ?? []).filter((nodeId) => blocks[nodeId]?.data?.parentId === id),
      },
    ])
  )
}

async function migrateRawNormalized(
  workflowId: string,
  raw: RawNormalizedWorkflow,
  credentialIdsByAccount: CredentialIdsByAccount
): Promise<NormalizedWorkflowData> {
  const { blocks: finalBlocks, migrated } = await applyBlockMigrations(
    raw.blocks,
    credentialIdsByAccount
  )

  if (migrated) {
    // Deliberate fire-and-forget persistence on the global pool: it must not
    // join (or block) a read transaction this load may be running inside, so
    // it escapes the transaction context instead of tripping the wire.
    runOutsideTransactionContext(() => {
      Promise.resolve().then(() =>
        persistMigratedBlocks(workflowId, raw.blocks, finalBlocks, raw.blockUpdatedAtById)
      )
    })
  }

  const patchedLoops: Record<string, Loop> = withHeldNodes(raw.loops, finalBlocks)
  const patchedParallels: Record<string, Parallel> = withHeldNodes(raw.parallels, finalBlocks)

  for (const id of Object.keys(raw.loops)) {
    if (finalBlocks[id]) {
      patchedLoops[id] = { ...patchedLoops[id], enabled: finalBlocks[id].enabled ?? true }
    }
  }
  for (const id of Object.keys(raw.parallels)) {
    if (finalBlocks[id]) {
      patchedParallels[id] = {
        ...patchedParallels[id],
        enabled: finalBlocks[id].enabled ?? true,
      }
    }
  }

  return {
    blocks: finalBlocks,
    edges: raw.edges,
    loops: patchedLoops,
    parallels: patchedParallels,
    isFromNormalizedTables: true,
  }
}

export async function loadWorkflowDeploymentSnapshot(
  workflowId: string,
  externalTx?: DbOrTx
): Promise<WorkflowState | null> {
  const loadSnapshot = async (tx: DbOrTx) => {
    const [normalizedData, [workflowRecord]] = await Promise.all([
      loadWorkflowFromNormalizedTables(workflowId, tx),
      tx
        .select({ variables: workflow.variables })
        .from(workflow)
        .where(eq(workflow.id, workflowId))
        .limit(1),
    ])

    if (!normalizedData) return null

    return buildWorkflowDeploymentSnapshot(normalizedData, workflowRecord?.variables)
  }

  if (externalTx) {
    return loadSnapshot(externalTx)
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`)
    return loadSnapshot(tx)
  })
}

export function buildWorkflowDeploymentSnapshot(
  normalizedData: NormalizedWorkflowData,
  variables: unknown
): WorkflowState {
  return {
    blocks: normalizedData.blocks,
    edges: normalizedData.edges,
    loops: normalizedData.loops,
    parallels: normalizedData.parallels,
    variables: (variables as WorkflowState['variables']) || {},
    lastSaved: Date.now(),
  }
}

/**
 * The one door every normalized-table write goes through, and therefore the one
 * place the workspace's integration allowlist can be enforced for all of them.
 *
 * `governance` is required rather than optional: a whole-graph write hands over
 * finished blocks naming whatever types it likes, so every caller has to state
 * whose grants judge them. Passing `{ subjectUserId: null }` is how a caller
 * declares itself actorless — the executor persisting a run's own graph, a fork
 * copying rows, workspace creation seeding a starter workflow — and that is a
 * claim a reader can check, where an omitted argument was not.
 *
 * The check runs before any transaction is opened so a refusal never holds the
 * workflow's row lock, and it throws rather than folding into the `{ success }`
 * union: the union collapses to a 500 at every caller, and this refusal is a
 * 403.
 */
const ADMITTED_WORKFLOW_STATE = Symbol('admitted-workflow-state')

export interface AdmittedWorkflowState {
  readonly [ADMITTED_WORKFLOW_STATE]: true
  readonly state: WorkflowState
}

/** Evaluates authoring policy before a compound mutation acquires database locks. */
export async function admitWorkflowState(
  state: WorkflowState,
  governance: WorkflowPersistGovernance
): Promise<AdmittedWorkflowState> {
  await assertNoWithheldBlockType(governance, Object.values(state.blocks))
  return { [ADMITTED_WORKFLOW_STATE]: true, state: structuredClone(state) }
}

/** Persists a previously admitted graph on the caller's business transaction. */
export async function saveAdmittedWorkflowState(
  tx: DbOrTx,
  workflowId: string,
  admitted: AdmittedWorkflowState
): Promise<{ success: boolean; error?: string }> {
  if (!admitted[ADMITTED_WORKFLOW_STATE]) throw new Error('Workflow state was not admitted')
  return saveWorkflowToNormalizedTablesRaw(workflowId, admitted.state, tx)
}

export async function saveWorkflowToNormalizedTables(
  workflowId: string,
  state: WorkflowState,
  governance: WorkflowPersistGovernance,
  externalTx?: DbOrTx
): Promise<{ success: boolean; error?: string }> {
  await assertNoWithheldBlockType(governance, Object.values(state.blocks))

  if (externalTx) {
    return saveWorkflowToNormalizedTablesRaw(workflowId, state, externalTx)
  }

  try {
    return await db.transaction(async (tx) => {
      await lockWorkflowForUpdate(tx, workflowId)
      return saveWorkflowToNormalizedTablesRaw(workflowId, state, tx)
    })
  } catch (error) {
    const message = getErrorMessage(error, 'Failed to save workflow state')
    logger.error(`Error saving workflow ${workflowId} to normalized tables:`, error)
    return { success: false, error: message }
  }
}

export async function workflowExistsInNormalizedTables(workflowId: string): Promise<boolean> {
  try {
    const { workflowBlocks } = await import('@sim/db')
    const blocks = await db
      .select({ id: workflowBlocks.id })
      .from(workflowBlocks)
      .where(eq(workflowBlocks.workflowId, workflowId))
      .limit(1)

    return blocks.length > 0
  } catch (error) {
    logger.error(`Error checking if workflow ${workflowId} exists in normalized tables:`, error)
    return false
  }
}

/**
 * Update the name and/or description metadata of an existing deployment version.
 * Returns the resulting name/description, or null if the version does not exist.
 */
export async function updateDeploymentVersionMetadata(params: {
  workflowId: string
  version: number
  name?: string | null
  description?: string | null
  tx?: DbOrTx
}): Promise<{ name: string | null; description: string | null } | null> {
  const executor = params.tx ?? db
  const updateData: { name?: string | null; description?: string | null } = {}
  if (params.name !== undefined) updateData.name = params.name
  if (params.description !== undefined) updateData.description = params.description

  if (Object.keys(updateData).length === 0) {
    const [row] = await executor
      .select({
        name: workflowDeploymentVersion.name,
        description: workflowDeploymentVersion.description,
      })
      .from(workflowDeploymentVersion)
      .where(
        and(
          eq(workflowDeploymentVersion.workflowId, params.workflowId),
          eq(workflowDeploymentVersion.version, params.version)
        )
      )
      .limit(1)
    return row ?? null
  }

  const [updated] = await executor
    .update(workflowDeploymentVersion)
    .set(updateData)
    .where(
      and(
        eq(workflowDeploymentVersion.workflowId, params.workflowId),
        eq(workflowDeploymentVersion.version, params.version)
      )
    )
    .returning({
      name: workflowDeploymentVersion.name,
      description: workflowDeploymentVersion.description,
    })
  return updated ?? null
}

export interface RegenerateStateInput {
  blocks?: Record<string, BlockState>
  edges?: Edge[]
  loops?: Record<string, Loop>
  parallels?: Record<string, Parallel>
  lastSaved?: number
  variables?: Record<string, unknown>
  metadata?: Record<string, unknown>
}

interface RegenerateStateOutput {
  blocks: Record<string, BlockState>
  edges: Edge[]
  loops: Record<string, Loop>
  parallels: Record<string, Parallel>
  lastSaved: number
  variables?: Record<string, unknown>
  metadata?: Record<string, unknown>
}

export function regenerateWorkflowStateIds(state: RegenerateStateInput): RegenerateStateOutput {
  const blockIdMapping = new Map<string, string>()
  const edgeIdMapping = new Map<string, string>()
  const loopIdMapping = new Map<string, string>()
  const parallelIdMapping = new Map<string, string>()

  Object.keys(state.blocks || {}).forEach((oldId) => {
    blockIdMapping.set(oldId, generateId())
  })

  ;(state.edges || []).forEach((edge: Edge) => {
    edgeIdMapping.set(edge.id, generateId())
  })

  Object.keys(state.loops || {}).forEach((oldId) => {
    loopIdMapping.set(oldId, generateId())
  })

  Object.keys(state.parallels || {}).forEach((oldId) => {
    parallelIdMapping.set(oldId, generateId())
  })

  const newBlocks: Record<string, BlockState> = {}
  const newEdges: Edge[] = []
  const newLoops: Record<string, Loop> = {}
  const newParallels: Record<string, Parallel> = {}

  Object.entries(state.blocks || {}).forEach(([oldId, block]) => {
    const newId = blockIdMapping.get(oldId)!
    const newBlock: BlockState = {
      ...block,
      id: newId,
      subBlocks: structuredClone(block.subBlocks),
      locked: false,
    }

    if (newBlock.data?.parentId) {
      const newParentId = blockIdMapping.get(newBlock.data.parentId)
      if (newParentId) {
        newBlock.data = { ...newBlock.data, parentId: newParentId }
      }
    }

    if (newBlock.subBlocks) {
      const updatedSubBlocks: Record<string, BlockState['subBlocks'][string]> = {}
      Object.entries(newBlock.subBlocks).forEach(([subId, subBlock]) => {
        const updatedSubBlock = { ...subBlock }

        if (
          typeof updatedSubBlock.value === 'string' &&
          blockIdMapping.has(updatedSubBlock.value)
        ) {
          updatedSubBlock.value = blockIdMapping.get(updatedSubBlock.value) ?? updatedSubBlock.value
        }

        if (
          isDynamicHandleSubblock(block.type, subId) &&
          typeof updatedSubBlock.value === 'string'
        ) {
          try {
            const parsed = JSON.parse(updatedSubBlock.value)
            if (Array.isArray(parsed) && remapConditionBlockIds(parsed, oldId, newId)) {
              updatedSubBlock.value = JSON.stringify(parsed)
            }
          } catch {}
        }

        updatedSubBlocks[subId] = updatedSubBlock
      })
      newBlock.subBlocks = updatedSubBlocks
    }

    newBlocks[newId] = newBlock
  })

  ;(state.edges || []).forEach((edge: Edge) => {
    const newId = edgeIdMapping.get(edge.id)!
    const newSource = blockIdMapping.get(edge.source) || edge.source
    const newTarget = blockIdMapping.get(edge.target) || edge.target
    const newSourceHandle =
      edge.sourceHandle && blockIdMapping.has(edge.source)
        ? remapConditionEdgeHandle(edge.sourceHandle, edge.source, newSource)
        : edge.sourceHandle

    newEdges.push({
      ...edge,
      id: newId,
      source: newSource,
      target: newTarget,
      sourceHandle: newSourceHandle,
    })
  })

  Object.entries(state.loops || {}).forEach(([oldId, loop]) => {
    const newId = loopIdMapping.get(oldId)!
    const newLoop: Loop = { ...loop, id: newId }

    if (newLoop.nodes) {
      newLoop.nodes = newLoop.nodes.map((nodeId: string) => blockIdMapping.get(nodeId) || nodeId)
    }

    newLoops[newId] = newLoop
  })

  Object.entries(state.parallels || {}).forEach(([oldId, parallel]) => {
    const newId = parallelIdMapping.get(oldId)!
    const newParallel: Parallel = { ...parallel, id: newId }

    if (newParallel.nodes) {
      newParallel.nodes = newParallel.nodes.map(
        (nodeId: string) => blockIdMapping.get(nodeId) || nodeId
      )
    }

    newParallels[newId] = newParallel
  })

  return {
    blocks: newBlocks,
    edges: newEdges,
    loops: newLoops,
    parallels: newParallels,
    lastSaved: state.lastSaved || Date.now(),
    ...(state.variables && { variables: state.variables }),
    ...(state.metadata && { metadata: state.metadata }),
  }
}

export async function undeployWorkflow(params: {
  workflowId: string
  tx?: DbOrTx
  onUndeployTransaction?: (tx: DbOrTx, result: { deploymentVersionIds: string[] }) => Promise<void>
}): Promise<{
  success: boolean
  error?: string
}> {
  const { workflowId, tx } = params

  const executeUndeploy = async (dbCtx: DbOrTx) => {
    if (!(await lockWorkflowForUpdate(dbCtx, workflowId))) {
      throw new Error('Workflow not found')
    }

    const deploymentVersions = await dbCtx
      .select({ id: workflowDeploymentVersion.id })
      .from(workflowDeploymentVersion)
      .where(eq(workflowDeploymentVersion.workflowId, workflowId))
    const deploymentVersionIds = deploymentVersions.map((version) => version.id)

    await supersedeInFlightDeploymentOperations(dbCtx, [workflowId])
    const { deleteSchedulesForWorkflow } = await import('@/lib/workflows/schedules/deploy')
    await deleteSchedulesForWorkflow(workflowId, dbCtx)
    await releaseWebhookPathClaims(dbCtx, [workflowId])

    await dbCtx
      .update(workflowDeploymentVersion)
      .set({ isActive: false })
      .where(eq(workflowDeploymentVersion.workflowId, workflowId))

    await dbCtx
      .update(workflow)
      .set({ isDeployed: false, deployedAt: null })
      .where(eq(workflow.id, workflowId))

    await params.onUndeployTransaction?.(dbCtx, { deploymentVersionIds })
  }

  try {
    if (tx) {
      await executeUndeploy(tx)
    } else {
      await db.transaction(async (txn) => {
        await executeUndeploy(txn)
      })
    }

    logger.info(`Undeployed workflow ${workflowId}`)
    return { success: true }
  } catch (error) {
    logger.error(`Error undeploying workflow ${workflowId}:`, error)
    return {
      success: false,
      error: getErrorMessage(error, 'Failed to undeploy workflow'),
    }
  }
}

/**
 * Resolves the deployment version that precedes the currently active one —
 * the default rollback target when no explicit version is given.
 */
export async function findPreviousDeploymentVersion(
  workflowId: string
): Promise<
  { ok: true; version: number } | { ok: false; reason: 'no_active_version' | 'no_previous_version' }
> {
  const [activeRow] = await db
    .select({ version: workflowDeploymentVersion.version })
    .from(workflowDeploymentVersion)
    .where(
      and(
        eq(workflowDeploymentVersion.workflowId, workflowId),
        eq(workflowDeploymentVersion.isActive, true)
      )
    )
    .limit(1)

  if (!activeRow) {
    return { ok: false, reason: 'no_active_version' }
  }

  const [previousRow] = await db
    .select({ version: workflowDeploymentVersion.version })
    .from(workflowDeploymentVersion)
    .where(
      and(
        eq(workflowDeploymentVersion.workflowId, workflowId),
        lt(workflowDeploymentVersion.version, activeRow.version)
      )
    )
    .orderBy(desc(workflowDeploymentVersion.version))
    .limit(1)

  if (!previousRow) {
    return { ok: false, reason: 'no_previous_version' }
  }

  return { ok: true, version: previousRow.version }
}

/**
 * Fetches a single deployment version of a workflow, including its state
 * snapshot. Returns null when the version does not exist.
 */
export async function getWorkflowDeploymentVersion(
  workflowId: string,
  version: number | 'active'
): Promise<{
  id: string
  version: number
  name: string | null
  description: string | null
  isActive: boolean
  createdAt: Date
  state: unknown
} | null> {
  const versionPredicate =
    version === 'active'
      ? eq(workflowDeploymentVersion.isActive, true)
      : eq(workflowDeploymentVersion.version, version)
  const [row] = await db
    .select({
      id: workflowDeploymentVersion.id,
      version: workflowDeploymentVersion.version,
      name: workflowDeploymentVersion.name,
      description: workflowDeploymentVersion.description,
      isActive: workflowDeploymentVersion.isActive,
      createdAt: workflowDeploymentVersion.createdAt,
      state: workflowDeploymentVersion.state,
    })
    .from(workflowDeploymentVersion)
    .where(and(eq(workflowDeploymentVersion.workflowId, workflowId), versionPredicate))
    .limit(1)

  return row ?? null
}

/**
 * Resolves a deployment version number to its row id without reading the
 * version's state. Returns null when the workflow has no such version.
 */
export async function getWorkflowDeploymentVersionId(
  workflowId: string,
  version: number
): Promise<string | null> {
  const [row] = await db
    .select({ id: workflowDeploymentVersion.id })
    .from(workflowDeploymentVersion)
    .where(
      and(
        eq(workflowDeploymentVersion.workflowId, workflowId),
        eq(workflowDeploymentVersion.version, version)
      )
    )
    .limit(1)

  return row?.id ?? null
}

export interface ListWorkflowVersionsOptions {
  /** Caps the rows read. Omitted reads every version. */
  limit?: number
  /**
   * Keyset bound for the `version DESC` ordering: returns only versions
   * strictly below this number, i.e. the page *after* it. Paired with `limit`
   * this keeps a paginated caller off a full-table read.
   */
  afterVersion?: number
}

export async function listWorkflowVersions(
  workflowId: string,
  options: ListWorkflowVersionsOptions = {}
): Promise<{
  versions: Array<{
    id: string
    version: number
    name: string | null
    description: string | null
    isActive: boolean
    createdAt: Date
    createdBy: string | null
    deployedByName: string | null
    latestOperationStatus: string | null
  }>
}> {
  const { user } = await import('@sim/db')

  const versionConditions = [eq(workflowDeploymentVersion.workflowId, workflowId)]
  if (options.afterVersion !== undefined) {
    versionConditions.push(lt(workflowDeploymentVersion.version, options.afterVersion))
  }

  const versionQuery = db
    .select({
      id: workflowDeploymentVersion.id,
      version: workflowDeploymentVersion.version,
      name: workflowDeploymentVersion.name,
      description: workflowDeploymentVersion.description,
      isActive: workflowDeploymentVersion.isActive,
      createdAt: workflowDeploymentVersion.createdAt,
      createdBy: workflowDeploymentVersion.createdBy,
      deployedByName: user.name,
    })
    .from(workflowDeploymentVersion)
    .leftJoin(user, eq(workflowDeploymentVersion.createdBy, user.id))
    .where(and(...versionConditions))
    .orderBy(desc(workflowDeploymentVersion.version))

  const [rows, [currentOperation]] = await Promise.all([
    options.limit !== undefined ? versionQuery.limit(options.limit) : versionQuery,
    /**
     * Only the workflow's current (latest-generation) operation carries a
     * status marker: a failed or in-flight attempt is live information until
     * the next deploy action supersedes it, at which point it is history and
     * the marker clears rather than sticking to old versions forever.
     */
    db
      .select({
        deploymentVersionId: workflowDeploymentOperation.deploymentVersionId,
        status: workflowDeploymentOperation.status,
      })
      .from(workflowDeploymentOperation)
      .where(eq(workflowDeploymentOperation.workflowId, workflowId))
      .orderBy(desc(workflowDeploymentOperation.generation))
      .limit(1),
  ])

  return {
    versions: rows.map((row) => ({
      ...row,
      deployedByName: row.deployedByName ?? (row.createdBy === 'admin-api' ? 'Admin' : null),
      latestOperationStatus:
        currentOperation && currentOperation.deploymentVersionId === row.id
          ? currentOperation.status
          : null,
    })),
  }
}
