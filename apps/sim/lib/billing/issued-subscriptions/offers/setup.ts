import { db } from '@sim/db'
import { outboxEvent, workspace } from '@sim/db/schema'
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import { parseEnterpriseProvisionPayload } from '@/lib/billing/enterprise-outbox'
import { ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE } from '@/lib/billing/enterprise-outbox-events'
import { ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE } from '@/lib/billing/enterprise-owner-claim-events'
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

function unfinished(...steps: OutboxStepState[]): SubscriptionOfferSetup {
  if (steps.some((step) => step.status === 'dead_letter')) {
    return { status: 'failed', workspaceId: null }
  }
  return { status: steps.some(hasRetried) ? 'retrying' : 'pending', workspaceId: null }
}

/**
 * The setup state of a claim whose issue operation is `operationId`, or null when the operation
 * cannot be read. Setup is ready only once the issue operation completed and every chosen
 * workspace's move completed; any step in `dead_letter` fails it. A backfilled owner claim points
 * at its activation event until that event starts the real issue operation and repoints the offer,
 * so the activation reports as unfinished rather than unreadable.
 */
export async function readSubscriptionOfferSetup(
  operationId: string,
  organizationId: string
): Promise<SubscriptionOfferSetup | null> {
  const [operation] = await db
    .select({
      eventType: outboxEvent.eventType,
      status: outboxEvent.status,
      lastError: outboxEvent.lastError,
      payload: outboxEvent.payload,
      createdAt: outboxEvent.createdAt,
    })
    .from(outboxEvent)
    .where(eq(outboxEvent.id, operationId))
    .limit(1)
  if (!operation) return null
  if (operation.eventType === ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE) return unfinished(operation)
  const workspaceIds = selectedWorkspaceIds(operation.payload)
  if (!workspaceIds) return null
  if (operation.status === 'dead_letter') return unfinished(operation)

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
  const moved = new Set(
    moves.filter((move) => move.status === 'completed').map((move) => move.workspaceId)
  )
  if (operation.status !== 'completed' || !workspaceIds.every((id) => moved.has(id))) {
    return unfinished(operation, ...moves)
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
