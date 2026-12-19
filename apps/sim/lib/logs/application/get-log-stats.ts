import { workflowExecutionLogs } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { MAX_STATS_WORKFLOWS } from '@/lib/api/contracts/logs'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { logDelegationAuthorization } from '@/lib/logs/application/authorization'
import { logOperations } from '@/lib/logs/application/operations'
import { buildFilterConditions, type LogFilterParams } from '@/lib/logs/filters'
import { expandFolderIdsWithDescendants } from '@/lib/logs/folder-expansion'
import { folderScopeCondition, resolveLogFolderScope } from '@/lib/logs/folder-scope'
import {
  assertLogCostQueryAllowed,
  logProjectionSubjectUserId,
  resolveLogFieldProjection,
} from '@/lib/logs/projection'
import { buildLogFilters, type LogFilters } from '@/lib/logs/public-filters'
import { buildDashboardStats, resolveLogStatsWindow } from '@/lib/logs/stats'
import { readLogStatsBounds, readLogStatsSegments } from '@/lib/logs/stats-queries'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

export interface GetLogStatsInput {
  workspaceId: string
  filters: Omit<LogFilters, 'workspaceId' | 'folderIds' | 'cursor' | 'order'>
  folderPaths?: string[]
  segmentCount: number
  /**
   * Whether buckets with no runs are published. Off unless asked: this surface
   * is read by callers that pay per byte of response, and a dense series of
   * `segmentCount` zero rows says nothing the totals do not.
   */
  includeEmpty?: boolean
}

export type GetLogStatsResult = ReturnType<typeof buildDashboardStats>

/**
 * Time-bucketed run counts, success counts, and mean latency for a workspace —
 * per workflow and in aggregate.
 *
 * The read and the aggregation are shared with the first-party dashboard's
 * {@link getDashboardLogStats}, under the same operation.
 */
export const getLogStats = defineAuthorizedWorkspaceUseCase({
  operation: logOperations.readStats,
  resolveContext: ({ input }: { input: GetLogStatsInput }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: logDelegationAuthorization(),
  execute: async ({ input, context }): Promise<GetLogStatsResult> => {
    const folderScope = input.folderPaths
      ? await resolveLogFolderScope(context.workspaceId, input.folderPaths)
      : undefined

    const where = and(
      buildLogFilters({ ...input.filters, workspaceId: context.workspaceId }),
      folderScope ? folderScopeCondition(folderScope) : undefined
    )

    const bounds = await readLogStatsBounds(where)
    const window = resolveLogStatsWindow(bounds, input.segmentCount, {
      requestedStart: input.filters.startDate,
      requestedEnd: input.filters.endDate,
    })
    const includeHandledErrors = input.filters.includeHandledErrors === true
    const rows = await readLogStatsSegments(
      where,
      window.startTime.toISOString(),
      window.segmentMs,
      { countHandledErrors: includeHandledErrors }
    )
    return buildDashboardStats(rows, window, input.segmentCount, {
      maxWorkflows: MAX_STATS_WORKFLOWS,
      includeEmpty: input.includeEmpty === true,
      includeHandledErrors,
    })
  },
})

export interface GetDashboardLogStatsInput extends LogFilterParams {
  segmentCount: number
}

/**
 * The logs page's dashboard stats: the same operation, read and aggregation as {@link getLogStats},
 * over the logs page's own filter grammar (free-text search, folder ids with their descendants,
 * cost and duration comparisons) and as the dense, uncapped series the dashboard charts.
 *
 * A cost comparison from a viewer whose group withholds spend is refused: the run counts it would
 * answer with are a bisection oracle over exactly the figure the group withholds.
 */
export const getDashboardLogStats = defineAuthorizedWorkspaceUseCase({
  operation: logOperations.readStats,
  resolveContext: ({ input }: { input: GetDashboardLogStatsInput }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: logDelegationAuthorization(),
  execute: async ({ principal, input, context }) => {
    const projection = await resolveLogFieldProjection(
      logProjectionSubjectUserId(principal),
      context.workspaceId,
      context.workspaceOrganizationId
    )
    assertLogCostQueryAllowed(input, projection)

    const params: LogFilterParams = {
      ...input,
      workspaceId: context.workspaceId,
      folderIds: input.folderIds
        ? await expandFolderIdsWithDescendants(context.workspaceId, input.folderIds)
        : undefined,
    }
    const workspaceCondition = eq(workflowExecutionLogs.workspaceId, context.workspaceId)
    const where =
      and(workspaceCondition, buildFilterConditions(params, { useSimpleLevelFilter: true })) ??
      workspaceCondition

    const bounds = await readLogStatsBounds(where)
    const window = resolveLogStatsWindow(bounds, input.segmentCount, {
      requestedStart: input.startDate ? new Date(input.startDate) : undefined,
      requestedEnd: input.endDate ? new Date(input.endDate) : undefined,
    })
    const rows = await readLogStatsSegments(where, window.startTime.toISOString(), window.segmentMs)
    return buildDashboardStats(rows, window, input.segmentCount).stats
  },
})
