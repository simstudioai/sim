import { db } from '@sim/db'
import { user, workspace } from '@sim/db/schema'
import { and, eq, isNotNull, isNull, type SQL, sql } from 'drizzle-orm'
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
  type ListSortOrder,
  listOrderBy,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isoText, liveItems } from '@/lib/workspaces/retirement/items'
import { retiredWorkspaceDeletesAt } from '@/lib/workspaces/retirement/state'

/** The retired workspace a report describes. */
export interface RetiredWorkspaceSummary {
  id: string
  name: string
  memberUserId: string | null
  /** The departed member, while their account exists. */
  member: { name: string; email: string } | null
  retiredAt: Date
  deletesAt: Date
}

/**
 * A retired, unarchived workspace of the organization, or not-found: one in another organization,
 * one that is active, and one already deleted all answer the same.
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
      memberName: user.name,
      memberEmail: user.email,
    })
    .from(workspace)
    .leftJoin(user, eq(user.id, workspace.memberUserId))
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
        isNotNull(workspace.retiredAt),
        isNull(workspace.archivedAt)
      )
    )
    .limit(1)
  if (!row?.retiredAt) throw new OrchestrationError('not_found', 'Retired workspace not found')
  return {
    id: row.id,
    name: row.name,
    memberUserId: row.memberUserId,
    member:
      row.memberName !== null && row.memberEmail !== null
        ? { name: row.memberName, email: row.memberEmail }
        : null,
    retiredAt: row.retiredAt,
    deletesAt: retiredWorkspaceDeletesAt(row.retiredAt),
  }
}

/**
 * Every item of one kind the report shows, as a subquery both the counts and the pages read, so
 * they cannot disagree.
 */
function reportItems(kind: RetiredWorkspaceReportKind, workspaceId: string): SQL {
  return sql`(SELECT live.*, 'pending' AS status FROM ${liveItems(kind, workspaceId)} AS live)`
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

/** One page of one kind of item, in name order. */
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
    SELECT id, name, parent_item_id, ${isoText(sql`created_at`)} AS created_at,
      ${isoText(sql`last_used_at`)} AS last_used_at, usage, status, details
    FROM ${reportItems(kind, source.id)} AS items
    ${after ? sql`WHERE ${after}` : sql``}
    ORDER BY ${sql.join(listOrderBy(keysetColumns(ITEM_KEYS), sortOrder), sql`, `)}
    LIMIT ${limit + 1}`)
  const page = keysetPage(ITEM_KEYS, [...rows], limit)
  return {
    nextCursorKeys: page.nextCursorKeys,
    data: page.data.map((row) =>
      v2RetiredWorkspaceItemSchema.parse({
        ...row.details,
        kind,
        id: row.id,
        name: row.name,
        workflowId: row.parent_item_id,
        status: row.status,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        usage: row.usage,
        deletesAt: row.status === 'pending' ? source.deletesAt.toISOString() : null,
      })
    ),
  }
}
