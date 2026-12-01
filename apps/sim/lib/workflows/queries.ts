import { db } from '@sim/db'
import {
  customBlock,
  workflow,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
} from '@sim/db/schema'
import type { BlockState } from '@sim/workflow-types/workflow'
import { and, asc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { WorkflowListItem } from '@/lib/api/contracts/workflows'
import {
  type CursorKey,
  type KeysetKey,
  keysetColumns,
  keysetPage,
  type ListSortOrder,
  listOrderBy,
  numberKey,
  resumeKeyset,
  searchFilter,
  textKey,
  timestampKey,
} from '@/lib/api/list-query'
import {
  loadWorkflowFromNormalizedTables,
  loadWorkflowsFromNormalizedTables,
} from '@/lib/workflows/persistence/utils'
import { listAccessibleWorkspaceRowsForUser } from '@/lib/workspaces/utils'

type WorkflowListScope = 'active' | 'archived' | 'all'

export type WorkflowSortBy = 'position' | 'name' | 'createdAt' | 'updatedAt' | 'runCount'
export type WorkflowSortOrder = ListSortOrder

export interface WorkspaceWorkflowListRow {
  id: string
  name: string
  description: string | null
  folderId: string | null
  workspaceId: string | null
  isDeployed: boolean
  deployedAt: Date | null
  runCount: number
  lastRunAt: Date | null
  sortOrder: number
  createdAt: Date
  updatedAt: Date
}

const workspaceWorkflowId = textKey<WorkspaceWorkflowListRow>(workflow.id, (row) => row.id)
const workspaceWorkflowCreatedAt = timestampKey<WorkspaceWorkflowListRow>(
  workflow.createdAt,
  (row) => row.createdAt
)

const WORKFLOW_SORTS = {
  position: [
    numberKey<WorkspaceWorkflowListRow>(workflow.sortOrder, (row) => row.sortOrder),
    workspaceWorkflowCreatedAt,
    workspaceWorkflowId,
  ],
  name: [textKey<WorkspaceWorkflowListRow>(workflow.name, (row) => row.name), workspaceWorkflowId],
  createdAt: [workspaceWorkflowCreatedAt, workspaceWorkflowId],
  updatedAt: [
    timestampKey<WorkspaceWorkflowListRow>(workflow.updatedAt, (row) => row.updatedAt),
    workspaceWorkflowId,
  ],
  runCount: [
    numberKey<WorkspaceWorkflowListRow>(workflow.runCount, (row) => row.runCount),
    workspaceWorkflowId,
  ],
} satisfies Record<WorkflowSortBy, readonly KeysetKey<WorkspaceWorkflowListRow>[]>

export interface ListWorkspaceWorkflowsInput {
  workspaceId: string
  folderId?: string | null
  /** `active` (default) or `archived`; `all` is deliberately unavailable here. */
  scope?: 'active' | 'archived'
  deployedOnly: boolean
  search?: string
  sortBy: WorkflowSortBy
  sortOrder: WorkflowSortOrder
  cursorKeys?: CursorKey[]
  limit: number
}

/** Cursor-paged active workflow query used by the public workflow adapter. */
export async function listWorkspaceWorkflows(input: ListWorkspaceWorkflowsInput) {
  const keys = WORKFLOW_SORTS[input.sortBy]
  const resumeAfter = resumeKeyset(keys, input.cursorKeys, input.sortOrder)

  const folderCondition: SQL | undefined =
    input.folderId === undefined
      ? undefined
      : input.folderId === null
        ? isNull(workflow.folderId)
        : eq(workflow.folderId, input.folderId)

  const rows = await db
    .select({
      id: workflow.id,
      name: workflow.name,
      description: workflow.description,
      folderId: workflow.folderId,
      workspaceId: workflow.workspaceId,
      isDeployed: workflow.isDeployed,
      deployedAt: workflow.deployedAt,
      runCount: workflow.runCount,
      lastRunAt: workflow.lastRunAt,
      sortOrder: workflow.sortOrder,
      createdAt: workflow.createdAt,
      updatedAt: workflow.updatedAt,
    })
    .from(workflow)
    .where(
      and(
        eq(workflow.workspaceId, input.workspaceId),
        input.scope === 'archived' ? isNotNull(workflow.archivedAt) : isNull(workflow.archivedAt),
        folderCondition,
        input.deployedOnly ? eq(workflow.isDeployed, true) : undefined,
        searchFilter(workflow.name, input.search),
        resumeAfter
      )
    )
    .orderBy(...listOrderBy(keysetColumns(keys), input.sortOrder))
    .limit(input.limit + 1)

  return keysetPage(keys, rows, input.limit)
}

/** Active workflows in a workspace with exactly this name; names are not unique, so callers decide. */
export async function listActiveWorkflowsNamed(workspaceId: string, name: string) {
  return db
    .select({ id: workflow.id, name: workflow.name })
    .from(workflow)
    .where(
      and(
        eq(workflow.workspaceId, workspaceId),
        isNull(workflow.archivedAt),
        eq(workflow.name, name)
      )
    )
    .limit(2)
}

/** At most this many workflows answer {@link listActiveWorkflowIdsByIdOrName}. */
export const MAX_WORKFLOWS_BY_ID_OR_NAME = 100

/**
 * Ids of the active workflows of `workspaceId` whose id or exact name is one of `keys`, in one
 * query; null when more than {@link MAX_WORKFLOWS_BY_ID_OR_NAME} match, so no caller resolves
 * against a partial answer.
 */
export async function listActiveWorkflowIdsByIdOrName(
  workspaceId: string,
  keys: readonly string[]
): Promise<string[] | null> {
  if (keys.length === 0) return []
  const rows = await db
    .select({ id: workflow.id })
    .from(workflow)
    .where(
      and(
        eq(workflow.workspaceId, workspaceId),
        isNull(workflow.archivedAt),
        or(inArray(workflow.id, [...keys]), inArray(workflow.name, [...keys]))
      )
    )
    .limit(MAX_WORKFLOWS_BY_ID_OR_NAME + 1)
  return rows.length > MAX_WORKFLOWS_BY_ID_OR_NAME ? null : rows.map((row) => row.id)
}

/**
 * The blocks of the workflow state `executionId`, a run of `workflowId`, executed, as its log's
 * snapshot holds them; null when the run has no log.
 */
export async function loadRunSnapshotBlocks(
  workflowId: string,
  executionId: string
): Promise<Record<string, BlockState> | null> {
  const [row] = await db
    .select({
      blocks: sql<Record<
        string,
        BlockState
      > | null>`${workflowExecutionSnapshots.stateData} -> 'blocks'`,
    })
    .from(workflowExecutionLogs)
    .innerJoin(
      workflowExecutionSnapshots,
      eq(workflowExecutionSnapshots.id, workflowExecutionLogs.stateSnapshotId)
    )
    .where(
      and(
        eq(workflowExecutionLogs.executionId, executionId),
        eq(workflowExecutionLogs.workflowId, workflowId)
      )
    )
    .limit(1)
  return row?.blocks ?? null
}

/** Whether `workflowId` is the source workflow a custom block runs. */
export async function isCustomBlockSourceWorkflow(workflowId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: customBlock.id })
    .from(customBlock)
    .where(eq(customBlock.workflowId, workflowId))
    .limit(1)
  return row !== undefined
}

/** An active workflow's name by id, or null when it is archived or gone. */
export async function getActiveWorkflowName(workflowId: string): Promise<string | null> {
  const [row] = await db
    .select({ name: workflow.name })
    .from(workflow)
    .where(and(eq(workflow.id, workflowId), isNull(workflow.archivedAt)))
    .limit(1)
  return row?.name ?? null
}

/**
 * Loads one consistent workflow record + normalized definition snapshot. Both
 * the editor route and public metadata route derive their own response from
 * this read rather than issuing independent block/workflow queries.
 */
export async function loadWorkflowReadSnapshot(workflowId: string, workspaceId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`)
    const [normalizedData, [workflowRecord]] = await Promise.all([
      loadWorkflowFromNormalizedTables(workflowId, tx),
      tx
        .select()
        .from(workflow)
        .where(
          and(
            eq(workflow.id, workflowId),
            eq(workflow.workspaceId, workspaceId),
            isNull(workflow.archivedAt)
          )
        )
        .limit(1),
    ])
    return { normalizedData, workflowRecord: workflowRecord ?? null }
  })
}

/**
 * {@link loadWorkflowReadSnapshot} for many workflows of one workspace in one consistent
 * snapshot, by workflow id. A workflow that is archived or not in `workspaceId` is left out.
 */
export async function loadWorkflowReadSnapshots(
  workflowIds: readonly string[],
  workspaceId: string
) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`)
    const [graphs, records] = await Promise.all([
      loadWorkflowsFromNormalizedTables(workflowIds, workspaceId, tx),
      tx
        .select()
        .from(workflow)
        .where(
          and(
            inArray(workflow.id, [...workflowIds]),
            eq(workflow.workspaceId, workspaceId),
            isNull(workflow.archivedAt)
          )
        ),
    ])
    return new Map(
      records.map((workflowRecord) => [
        workflowRecord.id,
        { normalizedData: graphs.get(workflowRecord.id) ?? null, workflowRecord },
      ])
    )
  })
}

/**
 * Project only the columns declared in `workflowListItemSchema` so the result
 * matches the contract wire shape exactly. The full row is larger (`state`,
 * `variables`, `apiKey`, `runCount`, etc.) and would be dropped by the client
 * Zod parse anyway — narrowing here keeps the payload small. Keep aligned with
 * the contract.
 */
const listColumns = {
  id: workflow.id,
  name: workflow.name,
  description: workflow.description,
  workspaceId: workflow.workspaceId,
  folderId: workflow.folderId,
  sortOrder: workflow.sortOrder,
  createdAt: workflow.createdAt,
  updatedAt: workflow.updatedAt,
  archivedAt: workflow.archivedAt,
  locked: workflow.locked,
  forkSyncExcluded: workflow.forkSyncExcluded,
  isDeployed: workflow.isDeployed,
} as const

const orderByClause = [asc(workflow.sortOrder), asc(workflow.createdAt), asc(workflow.id)]

type WorkflowListRow = {
  id: string
  name: string
  description: string | null
  workspaceId: string | null
  folderId: string | null
  sortOrder: number
  createdAt: Date
  updatedAt: Date
  archivedAt: Date | null
  locked: boolean
  forkSyncExcluded: boolean
  isDeployed: boolean
}

/** Normalizes timestamp columns to ISO strings to honor the `WorkflowListItem` wire contract. */
function toListItem(row: WorkflowListRow): WorkflowListItem {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  }
}

function scopeCondition(
  scope: WorkflowListScope,
  base: ReturnType<typeof eq> | ReturnType<typeof inArray>
) {
  if (scope === 'all') return base
  if (scope === 'archived') return and(base, sql`${workflow.archivedAt} IS NOT NULL`)
  return and(base, isNull(workflow.archivedAt))
}

/** Keyset behind the workspace-ordered workflow list: manual position, then creation time, then id. */
const listWorkflowKeys = WORKFLOW_SORTS.position

interface FetchWorkflowListRowsInput {
    userId: string
    workspaceId?: string
    scope: WorkflowListScope
    limit?: number
    cursorKeys?: CursorKey[]
}

/**
 * Raw rows for {@link listWorkflowsForUser} and {@link listWorkflowsPageForUser}.
  * With `limit`, reads one page past the cursor in workspace order (`limit + 1`)
   * rows, so the caller can tell whether another page exists); without it, reads
    * the whole set exactly as before. The paged read orders on the keyset
     * expressions (millisecond-truncated `createdAt`) so the ordering is exactly
      * the ordering a cursor can express — ordering on the raw column would
       * re-admit the page's last row.
        */
async function fetchWorkflowListRows({
    userId,
    workspaceId,
    scope,
    limit,
    cursorKeys,
}: FetchWorkflowListRowsInput): Promise<WorkflowListRow[]> {
    const resumeAfter =
          limit === undefined ? undefined : resumeKeyset(listWorkflowKeys, cursorKeys, 'asc')
    const orderBy =
          limit === undefined ? orderByClause : listOrderBy(keysetColumns(listWorkflowKeys), 'asc')

    const selectPage = (where: SQL | undefined) => {
          const query = db
            .select(listColumns)
            .from(workflow)
            .where(where)
            .orderBy(...orderBy)
          return limit === undefined ? query : query.limit(limit + 1)
    }

    if (workspaceId) {
          return selectPage(
                  and(scopeCondition(scope, eq(workflow.workspaceId, workspaceId)), resumeAfter)
                )
    }

    const accessibleRows = await listAccessibleWorkspaceRowsForUser(userId, 'all')
    const workspaceIds = accessibleRows.map((row) => row.workspace.id)
    if (workspaceIds.length === 0) return []

    return selectPage(
          and(scopeCondition(scope, inArray(workflow.workspaceId, workspaceIds)), resumeAfter)
        )
}

/**
 * Lists workflows visible to a user as the contract wire shape, shared by the
 * `GET /api/workflows` route and the workspace sidebar prefetch. Performs no auth
 * or membership checks — callers enforce access before invoking.
 *
 * With `workspaceId`, returns that workspace's workflows; without it, returns
 * workflows across every workspace the user has permissions on.
 */
export async function listWorkflowsForUser({
  userId,
  workspaceId,
  scope,
}: {
  userId: string
  workspaceId?: string
  scope: WorkflowListScope
}): Promise<WorkflowListItem[]> {
    const rows = await fetchWorkflowListRows({ userId, workspaceId, scope })
        return rows.map(toListItem)
}

export interface WorkflowListPage {
    data: WorkflowListItem[]
    nextCursorKeys: CursorKey[] | null
}

/**
 * One cursor page of the workflows visible to a user, in workspace order,
  * for `GET /api/workflows`. Same rows and access rules as
   * {@link listWorkflowsForUser}, but capped at `limit` rows past `cursorKeys`
    * with the keys that resume the next page (`null` on the last page).
     */
export async function listWorkflowsPageForUser({
    userId,
    workspaceId,
    scope,
    limit,
    cursorKeys,
}: {
    userId: string
    workspaceId?: string
    scope: WorkflowListScope
    limit: number
    cursorKeys?: CursorKey[]
}): Promise<WorkflowListPage> {
    const rows = await fetchWorkflowListRows({ userId, workspaceId, scope, limit, cursorKeys })
    const page = keysetPage(listWorkflowKeys, rows, limit)
    return { data: page.data.map(toListItem), nextCursorKeys: page.nextCursorKeys }
}
