import { AuditAction, AuditResourceType } from '@sim/audit'
import { workflowExecutionLogs } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { logDelegationAuthorization } from '@/lib/logs/application/authorization'
import { logOperations } from '@/lib/logs/application/operations'
import { readLogExportRecords } from '@/lib/logs/export-rows'
import { buildFilterConditions, type LogFilterParams } from '@/lib/logs/filters'
import { expandFolderIdsWithDescendants } from '@/lib/logs/folder-expansion'
import {
  assertLogCostQueryAllowed,
  resolvePrincipalLogFieldProjection,
} from '@/lib/logs/projection'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

/**
 * Exports a workspace's runs, under the logs page's filters, as records for a CSV download.
 *
 * Authorization, the viewer's projection and the query are settled here, before the first byte:
 * `logs.export` is withheld by a permission group as a whole, and a cost-filtered export from a
 * viewer whose group withholds spend is refused, since answering it faithfully would make the
 * download a bisection oracle over the very figures its cost column blanks. The records are read
 * lazily as the caller streams them, always under the workspace predicate built here.
 */
export const exportLogsUseCase = defineAuthorizedWorkspaceUseCase({
  operation: logOperations.export,
  resolveContext: ({ input }: { input: LogFilterParams }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: logDelegationAuthorization(),
  async execute({ principal, input, context }) {
    const projection = await resolvePrincipalLogFieldProjection(principal, context)
    assertLogCostQueryAllowed(input, projection)

    const params: LogFilterParams = {
      ...input,
      workspaceId: context.workspaceId,
      folderIds: input.folderIds
        ? await expandFolderIdsWithDescendants(context.workspaceId, input.folderIds)
        : undefined,
    }
    const workspaceCondition = eq(workflowExecutionLogs.workspaceId, context.workspaceId)
    return {
      records: readLogExportRecords({
        where: and(workspaceCondition, buildFilterConditions(params)) ?? workspaceCondition,
        workspaceId: context.workspaceId,
        viewerUserId: principal.userId,
        projection,
      }),
    }
  },
  /** Recorded before the first row streams. Search text can quote run content, so only its use is. */
  projectAudit({ input, context }) {
    const { workspaceId, search, ...filters } = input
    return {
      action: AuditAction.WORKFLOW_RUN_LOGS_EXPORTED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: context.workspaceId,
      description: 'Exported workflow run logs',
      metadata: { format: 'csv', filters, searched: Boolean(search) },
    }
  },
})
