import {
  chat,
  document,
  documentLastUsed,
  knowledgeBase,
  userTableDefinitions,
  webhook,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowMcpServer,
  workflowSchedule,
  workspaceFileLastUsed,
  workspaceFiles,
} from '@sim/db/schema'
import { and, type SQL, sql, type SQLWrapper } from 'drizzle-orm'
import type { RetiredWorkspaceReportKind } from '@/lib/api/contracts/v2/retired-workspaces'
import { ACTIVE_DOCUMENT_CONDITIONS } from '@/lib/knowledge/documents/active'
import { documentConnectorIsActive } from '@/lib/knowledge/documents/connector-lifecycle'
import { currentRowCountSql } from '@/lib/table/row-changes'
import { fileOwnerCondition } from '@/lib/workspace-files/ownership-query'

/** A UTC timestamp without time zone as the ISO 8601 text the API returns. */
export function isoText(timestamp: SQLWrapper): SQL {
  return sql`to_char(${timestamp}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
}

/**
 * Whether a workflow, or a schedule of it, ran. A run is counted and timed only once it settles, so
 * one that is paused or whose count was lost shows only in the workflow's logs: `never_used` needs
 * no count and no log. The log lookup is one index probe, for a workflow with no count alone.
 */
function runUsage(lastRunAt: SQLWrapper): SQL {
  return sql`CASE WHEN ${lastRunAt} IS NOT NULL THEN 'used'
    WHEN ${workflow.runCount} = 0 AND NOT EXISTS (SELECT 1 FROM ${workflowExecutionLogs}
      WHERE ${workflowExecutionLogs.workflowId} = ${workflow.id}) THEN 'never_used'
    ELSE 'not_tracked' END`
}

function liveWorkflow(workspaceId: string): SQL {
  return sql`${workflow.workspaceId} = ${workspaceId} AND ${workflow.archivedAt} IS NULL`
}

/** Joins a trigger row to the live deployment of its own workflow, which is what serves it. */
function liveDeployment(deploymentVersionId: SQLWrapper): SQL {
  return sql`INNER JOIN ${workflowDeploymentVersion}
    ON ${workflowDeploymentVersion.id} = ${deploymentVersionId}
    AND ${workflowDeploymentVersion.workflowId} = ${workflow.id}
    AND ${workflowDeploymentVersion.isActive} = true`
}

const NOT_TRACKED = sql`NULL::timestamp, 'not_tracked'`

/**
 * Each kind's live items in one shape: `id`, `name`, `parent_item_id` (the workflow a schedule or
 * deployment belongs to), `created_at`, `last_used_at`, `usage`, and the kind's own fields as
 * `details`, named as the API names them. Details are copied into lasting records, so they never
 * hold a webhook path, token, credential or configuration.
 */
const LIVE_ITEMS: Record<RetiredWorkspaceReportKind, (workspaceId: string) => SQL> = {
  workflow: (workspaceId) => sql`
    SELECT ${workflow.id} AS id, ${workflow.name} AS name, NULL::text AS parent_item_id,
      ${workflow.createdAt} AS created_at, ${workflow.lastRunAt} AS last_used_at,
      ${runUsage(workflow.lastRunAt)} AS usage,
      jsonb_build_object('isDeployed', ${workflow.isDeployed},
        'deployedAt', ${isoText(workflow.deployedAt)}, 'runCount', ${workflow.runCount}) AS details
    FROM ${workflow}
    WHERE ${liveWorkflow(workspaceId)}`,

  schedule: (workspaceId) => {
    /** A failed run stamps only the failure time, and it ran all the same. */
    const lastRunAt = sql`GREATEST(${workflowSchedule.lastRanAt}, ${workflowSchedule.lastFailedAt})`
    return sql`
    SELECT ${workflowSchedule.id} AS id, ${workflow.name} AS name, ${workflow.id} AS parent_item_id,
      ${workflowSchedule.createdAt} AS created_at, ${lastRunAt} AS last_used_at,
      -- Redeploying replaces the row and its times, so only a workflow that never ran says never.
      ${runUsage(lastRunAt)} AS usage,
      jsonb_build_object('cronExpression', ${workflowSchedule.cronExpression},
        'timezone', ${workflowSchedule.timezone},
        'scheduleStatus', CASE WHEN ${workflowSchedule.status} IN ('disabled', 'completed')
          THEN ${workflowSchedule.status} ELSE 'active' END,
        'nextRunAt', ${isoText(workflowSchedule.nextRunAt)}) AS details
    FROM ${workflowSchedule}
    INNER JOIN ${workflow} ON ${workflow.id} = ${workflowSchedule.workflowId}
    ${liveDeployment(workflowSchedule.deploymentVersionId)}
    WHERE ${liveWorkflow(workspaceId)} AND ${workflow.isDeployed} = true
      AND ${workflowSchedule.archivedAt} IS NULL AND ${workflowSchedule.blockId} IS NOT NULL
      AND COALESCE(${workflowSchedule.sourceType}, 'workflow') = 'workflow'`
  },

  /**
   * Every deployment, including a webhook or chat that is switched off, with `isActive` saying so:
   * Sim turns off a webhook that keeps failing, and what it ran can still be worth keeping.
   */
  deployment: (workspaceId) => sql`
    SELECT ${workflow.id} AS id, ${workflow.name} AS name, ${workflow.id} AS parent_item_id,
      COALESCE(${workflow.deployedAt}, ${workflow.createdAt}) AS created_at,
      NULL::timestamp AS last_used_at, 'not_tracked' AS usage,
      jsonb_build_object('deploymentType', 'api', 'identifier', NULL,
        'isPublic', ${workflow.isPublicApi}, 'isActive', true) AS details
    FROM ${workflow}
    WHERE ${liveWorkflow(workspaceId)} AND ${workflow.isDeployed} = true
    UNION ALL
    SELECT ${chat.id}, ${chat.title}, ${workflow.id}, ${chat.createdAt}, ${NOT_TRACKED},
      jsonb_build_object('deploymentType', 'chat', 'identifier', ${chat.identifier},
        'isPublic', ${chat.authType} = 'public',
        'isActive', ${chat.isActive} AND ${workflow.isDeployed})
    FROM ${chat}
    INNER JOIN ${workflow} ON ${workflow.id} = ${chat.workflowId}
    WHERE ${liveWorkflow(workspaceId)} AND ${chat.archivedAt} IS NULL
    UNION ALL
    SELECT ${webhook.id}, ${workflow.name}, ${workflow.id}, ${webhook.createdAt}, ${NOT_TRACKED},
      jsonb_build_object('deploymentType', 'webhook', 'identifier', ${webhook.provider},
        'isPublic', false, 'isActive', ${webhook.isActive})
    FROM ${webhook}
    INNER JOIN ${workflow} ON ${workflow.id} = ${webhook.workflowId}
    ${liveDeployment(webhook.deploymentVersionId)}
    WHERE ${liveWorkflow(workspaceId)} AND ${workflow.isDeployed} = true
      AND ${webhook.archivedAt} IS NULL AND ${webhook.blockId} IS NOT NULL
    UNION ALL
    SELECT ${workflowMcpServer.id}, ${workflowMcpServer.name}, NULL::text,
      ${workflowMcpServer.createdAt}, ${NOT_TRACKED},
      jsonb_build_object('deploymentType', 'mcp_server', 'identifier', NULL,
        'isPublic', ${workflowMcpServer.isPublic}, 'isActive', true)
    FROM ${workflowMcpServer}
    WHERE ${workflowMcpServer.workspaceId} = ${workspaceId}
      AND ${workflowMcpServer.deletedAt} IS NULL`,

  /**
   * Use counts over every document, including ones since excluded or archived. Recording is best
   * effort and a removed document takes its record with it, so no record never means never used.
   * The document reads are plain subqueries, which a count of the items skips.
   */
  knowledge_base: (workspaceId) => {
    const uses = sql`FROM ${document} INNER JOIN ${documentLastUsed}
        ON ${documentLastUsed.documentId} = ${document.id}
      WHERE ${document.knowledgeBaseId} = ${knowledgeBase.id}`
    return sql`
    SELECT ${knowledgeBase.id} AS id, ${knowledgeBase.name} AS name, NULL::text AS parent_item_id,
      ${knowledgeBase.createdAt} AS created_at,
      (SELECT max(${documentLastUsed.lastUsedAt}) AT TIME ZONE 'UTC' ${uses}) AS last_used_at,
      CASE WHEN EXISTS (SELECT 1 ${uses}) THEN 'used' ELSE 'not_tracked' END AS usage,
      jsonb_build_object('tokenCount', ${knowledgeBase.tokenCount}, 'documentCount',
        (SELECT count(*) FROM ${document} WHERE ${document.knowledgeBaseId} = ${knowledgeBase.id}
          AND ${and(...ACTIVE_DOCUMENT_CONDITIONS, documentConnectorIsActive())})) AS details
    FROM ${knowledgeBase}
    WHERE ${knowledgeBase.workspaceId} = ${workspaceId} AND ${knowledgeBase.deletedAt} IS NULL`
  },

  /** A trigger names its table under one of three keys; see `readCanonicalTriggerValue`. */
  table: (workspaceId) => sql`
    SELECT ${userTableDefinitions.id} AS id, ${userTableDefinitions.name} AS name,
      NULL::text AS parent_item_id, ${userTableDefinitions.createdAt} AS created_at,
      NULL::timestamp AS last_used_at, 'not_tracked' AS usage,
      jsonb_build_object('rowCount', ${currentRowCountSql}, 'startsWorkflows',
        EXISTS (SELECT 1 FROM ${webhook}
          INNER JOIN ${workflow} ON ${workflow.id} = ${webhook.workflowId}
          ${liveDeployment(webhook.deploymentVersionId)}
          WHERE ${liveWorkflow(workspaceId)} AND ${workflow.isDeployed} = true
            AND ${webhook.provider} = 'table' AND ${webhook.isActive} = true
            AND ${webhook.archivedAt} IS NULL
            AND COALESCE(NULLIF(${webhook.providerConfig}->>'tableId', ''),
              NULLIF(${webhook.providerConfig}->>'tableSelector', ''),
              NULLIF(${webhook.providerConfig}->>'manualTableId', '')) = ${userTableDefinitions.id}
        )) AS details
    FROM ${userTableDefinitions}
    WHERE ${userTableDefinitions.workspaceId} = ${workspaceId}
      AND ${userTableDefinitions.archivedAt} IS NULL`,

  /**
   * The workspace's own files, as its Files page lists them; chat uploads are not items. Recording
   * their use is best effort, so a file without a record is untracked, not unused.
   */
  file: (workspaceId) => {
    const lastUsedAt = sql`(${workspaceFileLastUsed.lastUsedAt} AT TIME ZONE 'UTC')`
    return sql`
    SELECT ${workspaceFiles.id} AS id, ${workspaceFiles.originalName} AS name,
      NULL::text AS parent_item_id, ${workspaceFiles.uploadedAt} AS created_at,
      ${lastUsedAt} AS last_used_at,
      CASE WHEN ${lastUsedAt} IS NULL THEN 'not_tracked' ELSE 'used' END AS usage,
      jsonb_build_object('sizeBytes', ${workspaceFiles.sizeBytes},
        'contentType', ${workspaceFiles.contentType}) AS details
    FROM ${workspaceFiles}
    LEFT JOIN ${workspaceFileLastUsed} ON ${workspaceFileLastUsed.fileId} = ${workspaceFiles.id}
    WHERE ${fileOwnerCondition({ entityType: 'workspace', entityId: workspaceId })}
      AND ${workspaceFiles.deletedAt} IS NULL`
  },
}

/** The live items of one kind as a parenthesized subquery, with {@link LIVE_ITEMS}' columns. */
export function liveItems(kind: RetiredWorkspaceReportKind, workspaceId: string): SQL {
  return sql`(${LIVE_ITEMS[kind](workspaceId)})`
}
