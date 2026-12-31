import { db } from '@sim/db'
import { retiredWorkspaceItemOutcome, user, workspace } from '@sim/db/schema'
import { and, eq, isNotNull, type SQL, sql } from 'drizzle-orm'
import {
  RETIRED_WORKSPACE_REPORT_KINDS,
  type RetiredWorkspaceCounts,
  type RetiredWorkspaceItem,
  type RetiredWorkspaceItemStatus,
  type RetiredWorkspaceReportKind,
  v2RetiredWorkspaceItemSchema,
} from '@/lib/api/contracts/v2/retired-workspaces'
import {
  type CursorKey,
  keysetColumns,
  keysetPage,
  listOrderBy,
  type ListSortOrder,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isoText, liveItems } from '@/lib/workspaces/retirement/items'
import { keptForMember, retiredWorkspaceDeletesAt } from '@/lib/workspaces/retirement/state'

/** The retired workspace a report describes. */
export interface RetiredWorkspaceSummary {
  id: string
  organizationId: string
  name: string
  memberUserId: string | null
  /** The member it belongs to, while their account exists. */
  member: { name: string; email: string } | null
  retiredAt: Date
  /** Null while it is kept for a member who is in the organization. */
  deletesAt: Date | null
  /** When it was deleted; null while it can still be transferred. */
  deletedAt: Date | null
}

/**
 * A retired workspace of the organization, deleted or not, or not-found: one in another
 * organization and one that is active again answer the same. Losing the organization's subscription
 * detaches its workspaces and ends their retirement, so a deleted one's report is unreachable from
 * then on, though its records remain.
 */
export async function findRetiredWorkspaceSummary(
  organizationId: string,
  workspaceId: string
): Promise<RetiredWorkspaceSummary> {
  const [row] = await db
    .select({
      id: workspace.id,
      name: workspace.name,
      memberUserId: workspace.memberUserId,
      retiredAt: workspace.retiredAt,
      isKept: keptForMember,
      deletedAt: workspace.archivedAt,
      memberName: user.name,
      memberEmail: user.email,
    })
    .from(workspace)
    .leftJoin(user, eq(user.id, workspace.memberUserId))
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
        isNotNull(workspace.retiredAt)
      )
    )
    .limit(1)
  if (!row?.retiredAt) throw new OrchestrationError('not_found', 'Retired workspace not found')
  return {
    id: row.id,
    organizationId,
    name: row.name,
    memberUserId: row.memberUserId,
    member:
      row.memberName !== null && row.memberEmail !== null
        ? { name: row.memberName, email: row.memberEmail }
        : null,
    retiredAt: row.retiredAt,
    deletesAt: row.isKept && !row.deletedAt ? null : retiredWorkspaceDeletesAt(row.retiredAt),
    deletedAt: row.deletedAt,
  }
}

/**
 * Every item of one kind the report shows, as a subquery both the counts and the pages read, so
 * they cannot disagree: live items without an outcome, then the recorded outcomes of this
 * retirement. Archiving turns the first into the second under the same names and ids, so a cursor
 * keeps its place across it.
 */
function reportItems(kind: RetiredWorkspaceReportKind, workspaceId: string): SQL {
  /** Plain subqueries throughout, so a count never computes the columns it does not read. */
  const recorded = sql`FROM ${retiredWorkspaceItemOutcome} AS outcome
    INNER JOIN ${workspace} AS source
      ON source.id = outcome.source_workspace_id AND source.retired_at = outcome.retired_at
    WHERE outcome.source_workspace_id = ${workspaceId} AND outcome.item_kind = ${kind}`
  return sql`(
    SELECT live.id, live.name, live.parent_item_id, live.created_at, live.last_used_at, live.usage,
      live.details, 'pending' AS status, NULL::text AS target_workspace_id
    FROM ${liveItems(kind, workspaceId)} AS live
    WHERE NOT EXISTS (SELECT 1 ${recorded} AND outcome.item_id = live.id)
    UNION ALL
    SELECT outcome.item_id, outcome.item_name, outcome.parent_item_id, outcome.item_created_at,
      outcome.item_last_used_at, outcome.item_usage, outcome.details, outcome.outcome,
      outcome.target_workspace_id
    ${recorded}
  )`
}

/** How many items of each kind the report shows, by status. */
export async function countRetiredWorkspaceItems(
  workspaceId: string
): Promise<RetiredWorkspaceCounts> {
  const rows = await db.execute<{
    kind: RetiredWorkspaceReportKind
    status: RetiredWorkspaceItemStatus
    n: number
  }>(
    sql.join(
      RETIRED_WORKSPACE_REPORT_KINDS.map(
        (kind) => sql`SELECT ${kind}::text AS kind, status, count(*)::int AS n
          FROM ${reportItems(kind, workspaceId)} AS items GROUP BY status`
      ),
      sql` UNION ALL `
    )
  )
  const none = () => ({ pending: 0, moved: 0, deleted: 0 })
  const counts: RetiredWorkspaceCounts = {
    workflow: none(),
    schedule: none(),
    deployment: none(),
    knowledge_base: none(),
    table: none(),
    file: none(),
  }
  for (const row of rows) counts[row.kind][row.status] = row.n
  return counts
}

interface ItemRow extends Record<string, unknown> {
  id: string
  name: string
  parent_item_id: string | null
  created_at: string
  last_used_at: string | null
  usage: string
  status: RetiredWorkspaceItemStatus
  details: Record<string, unknown>
  target_workspace_id: string | null
  target_name: string | null
}

/** Name order; `id` separates items of the same name. */
const ITEM_KEYS = [
  textKey<ItemRow>(sql`items.name`, (row) => row.name),
  textKey<ItemRow>(sql`items.id`, (row) => row.id),
]

export interface ListRetiredWorkspaceItemsInput {
  workspace: RetiredWorkspaceSummary
  kind: RetiredWorkspaceReportKind
  sortOrder: ListSortOrder
  limit: number
  cursorKeys?: CursorKey[]
}

/**
 * One page of one kind of item, in name order. A destination is named only while it is a live
 * workspace of the organization: one that left is no longer its administrators' to see.
 */
export async function listRetiredWorkspaceItems({
  workspace: source,
  kind,
  sortOrder,
  limit,
  cursorKeys,
}: ListRetiredWorkspaceItemsInput): Promise<{
  data: RetiredWorkspaceItem[]
  nextCursorKeys: CursorKey[] | null
}> {
  const after = resumeKeyset(ITEM_KEYS, cursorKeys, sortOrder)
  const rows = await db.execute<ItemRow>(sql`
    SELECT items.id, items.name, parent_item_id, ${isoText(sql`items.created_at`)} AS created_at,
      ${isoText(sql`last_used_at`)} AS last_used_at, usage, status, details,
      target_workspace_id, target.name AS target_name
    FROM ${reportItems(kind, source.id)} AS items
    LEFT JOIN ${workspace} AS target ON target.id = target_workspace_id
      AND target.organization_id = ${source.organizationId} AND target.archived_at IS NULL
    ${after ? sql`WHERE ${after}` : sql``}
    ORDER BY ${sql.join(listOrderBy(keysetColumns(ITEM_KEYS), sortOrder), sql`, `)}
    LIMIT ${limit + 1}`)
  const page = keysetPage(ITEM_KEYS, [...rows], limit)
  return {
    nextCursorKeys: page.nextCursorKeys,
    data: page.data.map((row) =>
      v2RetiredWorkspaceItemSchema.parse({
        /** Missing from a record made before it was kept. */
        startsWorkflows: false,
        ...row.details,
        kind,
        id: row.id,
        name: row.name,
        workflowId: row.parent_item_id,
        status: row.status,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        usage: row.usage,
        movedTo:
          row.target_workspace_id !== null && row.target_name !== null
            ? { workspaceId: row.target_workspace_id, name: row.target_name }
            : null,
        deletesAt: row.status === 'pending' ? (source.deletesAt?.toISOString() ?? null) : null,
      })
    ),
  }
}
