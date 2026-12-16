import { db } from '@sim/db'
import {
  chat,
  document,
  documentLastUsed,
  knowledgeBase,
  user,
  userTableDefinitions,
  webhook,
  workflow,
  workflowDeploymentVersion,
  workflowMcpServer,
  workflowSchedule,
  workspace,
  workspaceFileLastUsed,
  workspaceFiles,
} from '@sim/db/schema'
import { and, count, eq, isNotNull, isNull, or, type SQL, type SQLWrapper, sql } from 'drizzle-orm'
import type {
  RetiredWorkspaceItem,
  RetiredWorkspaceReportKind,
} from '@/lib/api/contracts/v2/retired-workspaces'
import {
  type CursorKey,
  type KeysetKey,
  keysetColumns,
  keysetPage,
  type ListSortOrder,
  listOrderBy,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
import { classifyContentUse, readContentUseTrackingStartedAt } from '@/lib/content-use/record'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { ACTIVE_DOCUMENT_CONDITIONS } from '@/lib/knowledge/service'
import { fileOwnerCondition } from '@/lib/workspace-files/ownership-query'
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

/** Workflows the report lists: every active workflow of the workspace. */
function workflowScope(workspaceId: string): SQL | undefined {
  return and(eq(workflow.workspaceId, workspaceId), isNull(workflow.archivedAt))
}

/** Knowledge bases, tables and files as the workspace archive deletes them. */
function knowledgeBaseScope(workspaceId: string): SQL | undefined {
  return and(eq(knowledgeBase.workspaceId, workspaceId), isNull(knowledgeBase.deletedAt))
}
function tableScope(workspaceId: string): SQL | undefined {
  return and(
    eq(userTableDefinitions.workspaceId, workspaceId),
    isNull(userTableDefinitions.archivedAt)
  )
}
/** The workspace's own files, as its Files page lists them; chat uploads are not items. */
function fileScope(workspaceId: string): SQL | undefined {
  return and(
    fileOwnerCondition({ entityType: 'workspace', entityId: workspaceId }),
    isNull(workspaceFiles.deletedAt)
  )
}

/** A schedule served by its workflow's live deployment. */
const liveScheduleDeployment = and(
  eq(workflowDeploymentVersion.id, workflowSchedule.deploymentVersionId),
  eq(workflowDeploymentVersion.isActive, true)
)
/** Schedules of the workspace's deployed workflows, as their live deployment serves them. */
function scheduleScope(workspaceId: string): SQL | undefined {
  return and(
    eq(workflow.workspaceId, workspaceId),
    eq(workflow.isDeployed, true),
    isNull(workflow.archivedAt),
    isNull(workflowSchedule.archivedAt),
    or(eq(workflowSchedule.sourceType, 'workflow'), isNull(workflowSchedule.sourceType)),
    isNotNull(workflowSchedule.blockId)
  )
}

/**
 * Every deployment of the workspace as one sequence: each deployed workflow's API, its chats, the
 * webhook triggers of its live deployment, and the workspace's workflow MCP servers.
 */
function deploymentRows(workspaceId: string): SQL {
  return sql`(
    SELECT ${workflow.id} AS id, 'api' AS deployment_type, ${workflow.name} AS name,
      ${workflow.id} AS workflow_id, NULL::text AS identifier, ${workflow.isPublicApi} AS is_public,
      COALESCE(${workflow.deployedAt}, ${workflow.createdAt}) AS created_at
    FROM ${workflow}
    WHERE ${workflow.workspaceId} = ${workspaceId} AND ${workflow.archivedAt} IS NULL
      AND ${workflow.isDeployed} = true
    UNION ALL
    SELECT ${chat.id}, 'chat', ${chat.title}, ${chat.workflowId}, ${chat.identifier},
      ${chat.authType} = 'public', ${chat.createdAt}
    FROM ${chat} INNER JOIN ${workflow} ON ${workflow.id} = ${chat.workflowId}
    WHERE ${workflow.workspaceId} = ${workspaceId} AND ${workflow.archivedAt} IS NULL
      AND ${chat.archivedAt} IS NULL
    UNION ALL
    SELECT ${webhook.id}, 'webhook', ${workflow.name}, ${webhook.workflowId}, ${webhook.provider},
      false, ${webhook.createdAt}
    FROM ${webhook}
    INNER JOIN ${workflow} ON ${workflow.id} = ${webhook.workflowId}
    INNER JOIN ${workflowDeploymentVersion}
      ON ${workflowDeploymentVersion.id} = ${webhook.deploymentVersionId}
      AND ${workflowDeploymentVersion.isActive} = true
    WHERE ${workflow.workspaceId} = ${workspaceId} AND ${workflow.archivedAt} IS NULL
      AND ${workflow.isDeployed} = true AND ${webhook.archivedAt} IS NULL
    UNION ALL
    SELECT ${workflowMcpServer.id}, 'mcp_server', ${workflowMcpServer.name}, NULL::text, NULL::text,
      ${workflowMcpServer.isPublic}, ${workflowMcpServer.createdAt}
    FROM ${workflowMcpServer}
    WHERE ${workflowMcpServer.workspaceId} = ${workspaceId} AND ${workflowMcpServer.deletedAt} IS NULL
  )`
}

/** How many items of each kind the workspace holds. */
export async function countRetiredWorkspaceItems(
  workspaceId: string
): Promise<Record<RetiredWorkspaceReportKind, number>> {
  const total = { n: count() }
  const [[workflows], [schedules], [deployments], [knowledgeBases], [tables], [files]] =
    await Promise.all([
      db.select(total).from(workflow).where(workflowScope(workspaceId)),
      db
        .select(total)
        .from(workflowSchedule)
        .innerJoin(workflow, eq(workflow.id, workflowSchedule.workflowId))
        .innerJoin(workflowDeploymentVersion, liveScheduleDeployment)
        .where(scheduleScope(workspaceId)),
      db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${deploymentRows(workspaceId)} AS deployments`
      ),
      db.select(total).from(knowledgeBase).where(knowledgeBaseScope(workspaceId)),
      db.select(total).from(userTableDefinitions).where(tableScope(workspaceId)),
      db.select(total).from(workspaceFiles).where(fileScope(workspaceId)),
    ])
  return {
    workflow: workflows.n,
    schedule: schedules.n,
    deployment: deployments.n,
    knowledge_base: knowledgeBases.n,
    table: tables.n,
    file: files.n,
  }
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null
}

/** A timestamp a raw statement returned, which the driver may hand back as text. */
function rawDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value))
}

export interface ListRetiredWorkspaceItemsInput {
  workspaceId: string
  deletesAt: Date
  kind: RetiredWorkspaceReportKind
  sortOrder: ListSortOrder
  limit: number
  cursorKeys?: CursorKey[]
}

interface NamedRow {
  id: string
  name: string
}

/** Every kind lists in name order; `id` separates items of the same name. */
function nameKeys(name: SQLWrapper, id: SQLWrapper): KeysetKey<NamedRow>[] {
  return [textKey<NamedRow>(name, (row) => row.name), textKey<NamedRow>(id, (row) => row.id)]
}

/**
 * One page of one kind of item, in name order. Each status is `pending`: nothing records an
 * item's outcome yet.
 */
export async function listRetiredWorkspaceItems(
  input: ListRetiredWorkspaceItemsInput
): Promise<{ data: RetiredWorkspaceItem[]; nextCursorKeys: CursorKey[] | null }> {
  const { workspaceId, sortOrder, limit, cursorKeys } = input
  const deletesAt = input.deletesAt.toISOString()
  const base = (row: NamedRow & { createdAt: Date }) => ({
    id: row.id,
    name: row.name,
    status: 'pending' as const,
    createdAt: row.createdAt.toISOString(),
    deletesAt,
  })

  switch (input.kind) {
    case 'workflow': {
      const keys = nameKeys(workflow.name, workflow.id)
      const rows = await db
        .select({
          id: workflow.id,
          name: workflow.name,
          isDeployed: workflow.isDeployed,
          deployedAt: workflow.deployedAt,
          runCount: workflow.runCount,
          lastRunAt: workflow.lastRunAt,
          createdAt: workflow.createdAt,
        })
        .from(workflow)
        .where(and(workflowScope(workspaceId), resumeKeyset(keys, cursorKeys, sortOrder)))
        .orderBy(...listOrderBy(keysetColumns(keys), sortOrder))
        .limit(limit + 1)
      const page = keysetPage(keys, rows, limit)
      return {
        nextCursorKeys: page.nextCursorKeys,
        data: page.data.map((row) => ({
          kind: 'workflow',
          ...base(row),
          lastUsedAt: iso(row.lastRunAt),
          /** Runs were counted before their time was, so a run with no time is untracked. */
          usage: row.lastRunAt ? 'used' : row.runCount === 0 ? 'never_used' : 'not_tracked',
          isDeployed: row.isDeployed,
          deployedAt: iso(row.deployedAt),
          runCount: row.runCount,
        })),
      }
    }
    case 'schedule': {
      const keys = nameKeys(workflow.name, workflowSchedule.id)
      const rows = await db
        .select({
          id: workflowSchedule.id,
          name: workflow.name,
          workflowId: workflow.id,
          cronExpression: workflowSchedule.cronExpression,
          timezone: workflowSchedule.timezone,
          status: workflowSchedule.status,
          nextRunAt: workflowSchedule.nextRunAt,
          lastRanAt: workflowSchedule.lastRanAt,
          createdAt: workflowSchedule.createdAt,
        })
        .from(workflowSchedule)
        .innerJoin(workflow, eq(workflow.id, workflowSchedule.workflowId))
        .innerJoin(workflowDeploymentVersion, liveScheduleDeployment)
        .where(and(scheduleScope(workspaceId), resumeKeyset(keys, cursorKeys, sortOrder)))
        .orderBy(...listOrderBy(keysetColumns(keys), sortOrder))
        .limit(limit + 1)
      const page = keysetPage(keys, rows, limit)
      return {
        nextCursorKeys: page.nextCursorKeys,
        data: page.data.map((row) => ({
          kind: 'schedule',
          ...base(row),
          lastUsedAt: iso(row.lastRanAt),
          usage: row.lastRanAt ? 'used' : 'never_used',
          workflowId: row.workflowId,
          cronExpression: row.cronExpression,
          timezone: row.timezone,
          scheduleStatus:
            row.status === 'disabled' || row.status === 'completed' ? row.status : 'active',
          nextRunAt: iso(row.nextRunAt),
        })),
      }
    }
    case 'deployment': {
      const keys = nameKeys(sql`deployments.name`, sql`deployments.id`)
      const after = resumeKeyset(keys, cursorKeys, sortOrder)
      const rows = await db.execute<{
        id: string
        deployment_type: 'api' | 'chat' | 'webhook' | 'mcp_server'
        name: string
        workflow_id: string | null
        identifier: string | null
        is_public: boolean
        created_at: unknown
      }>(sql`SELECT * FROM ${deploymentRows(workspaceId)} AS deployments
        ${after ? sql`WHERE ${after}` : sql``}
        ORDER BY ${sql.join(listOrderBy(keysetColumns(keys), sortOrder), sql`, `)}
        LIMIT ${limit + 1}`)
      const page = keysetPage(keys, [...rows], limit)
      return {
        nextCursorKeys: page.nextCursorKeys,
        data: page.data.map((row) => ({
          kind: 'deployment',
          ...base({ id: row.id, name: row.name, createdAt: rawDate(row.created_at) }),
          lastUsedAt: null,
          usage: 'not_tracked',
          deploymentType: row.deployment_type,
          workflowId: row.workflow_id,
          identifier: row.identifier,
          isPublic: row.is_public,
        })),
      }
    }
    case 'knowledge_base': {
      const keys = nameKeys(knowledgeBase.name, knowledgeBase.id)
      /** Each listed base's active documents, read once for their count and latest use. */
      const documentTotals = db
        .select({
          documentCount: count().as('document_count'),
          lastUsedAt: sql<Date | null>`max(${documentLastUsed.lastUsedAt})`
            .mapWith(documentLastUsed.lastUsedAt)
            .as('last_used_at'),
        })
        .from(document)
        .leftJoin(documentLastUsed, eq(documentLastUsed.documentId, document.id))
        .where(and(eq(document.knowledgeBaseId, knowledgeBase.id), ...ACTIVE_DOCUMENT_CONDITIONS))
        .as('document_totals')
      const [trackingStartedAt, rows] = await Promise.all([
        readContentUseTrackingStartedAt(),
        db
          .select({
            id: knowledgeBase.id,
            name: knowledgeBase.name,
            tokenCount: knowledgeBase.tokenCount,
            createdAt: knowledgeBase.createdAt,
            documentCount: documentTotals.documentCount,
            lastUsedAt: documentTotals.lastUsedAt,
          })
          .from(knowledgeBase)
          .crossJoinLateral(documentTotals)
          .where(and(knowledgeBaseScope(workspaceId), resumeKeyset(keys, cursorKeys, sortOrder)))
          .orderBy(...listOrderBy(keysetColumns(keys), sortOrder))
          .limit(limit + 1),
      ])
      const page = keysetPage(keys, rows, limit)
      return {
        nextCursorKeys: page.nextCursorKeys,
        data: page.data.map((row) => ({
          kind: 'knowledge_base',
          ...base(row),
          lastUsedAt: iso(row.lastUsedAt),
          usage: classifyContentUse(row.lastUsedAt, row.createdAt, trackingStartedAt),
          documentCount: row.documentCount,
          tokenCount: row.tokenCount,
        })),
      }
    }
    case 'table': {
      const keys = nameKeys(userTableDefinitions.name, userTableDefinitions.id)
      const rows = await db
        .select({
          id: userTableDefinitions.id,
          name: userTableDefinitions.name,
          rowCount: userTableDefinitions.rowCount,
          createdAt: userTableDefinitions.createdAt,
        })
        .from(userTableDefinitions)
        .where(and(tableScope(workspaceId), resumeKeyset(keys, cursorKeys, sortOrder)))
        .orderBy(...listOrderBy(keysetColumns(keys), sortOrder))
        .limit(limit + 1)
      const page = keysetPage(keys, rows, limit)
      return {
        nextCursorKeys: page.nextCursorKeys,
        data: page.data.map((row) => ({
          kind: 'table',
          ...base(row),
          lastUsedAt: null,
          usage: 'not_tracked',
          rowCount: row.rowCount,
        })),
      }
    }
    case 'file': {
      const keys = nameKeys(workspaceFiles.originalName, workspaceFiles.id)
      const [trackingStartedAt, rows] = await Promise.all([
        readContentUseTrackingStartedAt(),
        db
          .select({
            id: workspaceFiles.id,
            name: workspaceFiles.originalName,
            sizeBytes: workspaceFiles.sizeBytes,
            contentType: workspaceFiles.contentType,
            createdAt: workspaceFiles.uploadedAt,
            lastUsedAt: workspaceFileLastUsed.lastUsedAt,
          })
          .from(workspaceFiles)
          .leftJoin(workspaceFileLastUsed, eq(workspaceFileLastUsed.fileId, workspaceFiles.id))
          .where(and(fileScope(workspaceId), resumeKeyset(keys, cursorKeys, sortOrder)))
          .orderBy(...listOrderBy(keysetColumns(keys), sortOrder))
          .limit(limit + 1),
      ])
      const page = keysetPage(keys, rows, limit)
      return {
        nextCursorKeys: page.nextCursorKeys,
        data: page.data.map((row) => ({
          kind: 'file',
          ...base(row),
          lastUsedAt: iso(row.lastUsedAt),
          usage: classifyContentUse(row.lastUsedAt, row.createdAt, trackingStartedAt),
          sizeBytes: row.sizeBytes,
          contentType: row.contentType,
        })),
      }
    }
  }
}
