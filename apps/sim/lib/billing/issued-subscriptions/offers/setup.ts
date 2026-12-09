import { db } from '@sim/db'
import { outboxEvent, workspace } from '@sim/db/schema'
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import { parseEnterpriseProvisionPayload } from '@/lib/billing/enterprise-outbox'
import { ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE } from '@/lib/billing/enterprise-outbox-events'
import { parseSponsoredTeamIssuePayload } from '@/lib/billing/sponsorships/team-payload'

/**
 * Where a claimed offer's setup stands. The claim commits the organization at once; the plan
 * and the workspace moves finish in outbox steps afterwards.
 * - `pending`: steps are still running.
 * - `retrying`: a step failed and is being retried, so setup is taking longer than usual.
 * - `ready`: the plan applied and every chosen workspace moved.
 * - `failed`: a step ran out of retries and needs an operator.
 */
type SubscriptionOfferSetupStatus = 'pending' | 'retrying' | 'ready' | 'failed'

export interface SubscriptionOfferSetup {
  status: SubscriptionOfferSetupStatus
  /** Once ready, the first chosen workspace that is active, to open; null when all were archived. */
  workspaceId: string | null
}

interface OutboxStepState {
  status: string
  lastError: string | null
}

const RUNNING_STATUSES = new Set(['pending', 'processing'])

/** Reads the issue operation's selection: a sponsored Team payload or an Enterprise request. */
function selectedWorkspaceIds(payload: unknown): string[] | null {
  const team = parseSponsoredTeamIssuePayload(payload)
  if (team) return team.workspaceIds
  const enterprise = parseEnterpriseProvisionPayload(payload)
  return enterprise ? enterprise.request.workspaceIds : null
}

function hasRetried(step: OutboxStepState): boolean {
  return RUNNING_STATUSES.has(step.status) && step.lastError !== null
}

/**
 * The setup state of a claim whose issue operation is `operationId`, or null when the operation
 * cannot be read. Moves are scheduled only after the plan applies, so a chosen workspace with no
 * completed move keeps setup pending; any step in `dead_letter` fails it.
 */
export async function readSubscriptionOfferSetup(
  operationId: string,
  organizationId: string
): Promise<SubscriptionOfferSetup | null> {
  const [operation] = await db
    .select({
      status: outboxEvent.status,
      lastError: outboxEvent.lastError,
      payload: outboxEvent.payload,
      createdAt: outboxEvent.createdAt,
    })
    .from(outboxEvent)
    .where(eq(outboxEvent.id, operationId))
    .limit(1)
  if (!operation) return null
  const workspaceIds = selectedWorkspaceIds(operation.payload)
  if (!workspaceIds) return null
  if (operation.status === 'dead_letter') return { status: 'failed', workspaceId: null }

  const workspaceIdExpression = sql<string>`${outboxEvent.payload} ->> 'workspaceId'`
  const moves = await db
    .select({
      workspaceId: workspaceIdExpression,
      status: outboxEvent.status,
      lastError: outboxEvent.lastError,
    })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE),
        gte(outboxEvent.createdAt, operation.createdAt),
        sql`${outboxEvent.payload} ->> 'provisioningOperationId' = ${operationId}`
      )
    )
  if (moves.some((move) => move.status === 'dead_letter')) {
    return { status: 'failed', workspaceId: null }
  }

  const moved = new Set(
    moves.filter((move) => move.status === 'completed').map((move) => move.workspaceId)
  )
  if (!workspaceIds.every((id) => moved.has(id))) {
    const retrying = hasRetried(operation) || moves.some(hasRetried)
    return { status: retrying ? 'retrying' : 'pending', workspaceId: null }
  }

  const active =
    workspaceIds.length === 0
      ? []
      : await db
          .select({ id: workspace.id })
          .from(workspace)
          .where(
            and(
              inArray(workspace.id, workspaceIds),
              eq(workspace.organizationId, organizationId),
              isNull(workspace.archivedAt)
            )
          )
  const activeIds = new Set(active.map((row) => row.id))
  return { status: 'ready', workspaceId: workspaceIds.find((id) => activeIds.has(id)) ?? null }
}
