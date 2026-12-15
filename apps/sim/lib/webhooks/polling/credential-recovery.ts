import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { credential, webhook, workflow, workflowDeploymentVersion } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { assertWorkflowMutable, WorkflowLockedError } from '@sim/platform-authz/workflow'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import type { WebhookDisableReason } from '@/lib/webhooks/polling/disable-reasons'
import { enabledWebhookValues } from '@/lib/webhooks/polling/utils'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'
import { POLLING_PROVIDERS } from '@/triggers/constants'

const logger = createLogger('TriggerCredentialRecovery')

const CREDENTIAL_REVOKED: WebhookDisableReason = 'credential_revoked'

/** Polling triggers Sim turned off because their account was revoked. */
const offForRevokedAccount = and(
  inArray(webhook.provider, [...POLLING_PROVIDERS]),
  eq(webhook.isActive, false),
  eq(webhook.disabledReason, CREDENTIAL_REVOKED),
  isNull(webhook.archivedAt)
)

/**
 * Whether this person could turn on a trigger in this workspace by hand: write access, and a
 * permission group that does not withhold webhook triggers from them.
 */
async function mayEnableTriggersIn(userId: string, workspaceId: string): Promise<boolean> {
  const [permission, withheld] = await Promise.all([
    getUserEntityPermissions(userId, 'workspace', workspaceId),
    isWorkspaceCapabilityWithheld(userId, workspaceId, 'triggers.webhook'),
  ])
  return (permission === 'write' || permission === 'admin') && !withheld
}

async function isWorkflowUnlocked(workflowId: string): Promise<boolean> {
  try {
    await assertWorkflowMutable(workflowId)
    return true
  } catch (error) {
    if (error instanceof WorkflowLockedError) return false
    throw error
  }
}

/**
 * Turns back on the polling triggers Sim turned off because the provider revoked this account,
 * now that someone authorized it again: reconnecting is the only thing those triggers waited for.
 *
 * Reconnecting has no request principal to run the trigger use case under, so this applies the
 * gates that use case applies to the person who reconnected: only triggers the live deployment of
 * a deployed workflow serves, in a workspace where they have write access and their permission
 * group allows webhook triggers, on a workflow that is not locked. Each comes back as enabling it by
 * hand would leave it ({@link enabledWebhookValues}), with an audit entry naming them. Triggers
 * off for any other reason, or paused by a person, keep their state, including when a person
 * switches one between this read and the write.
 *
 * Best-effort: a failure is logged and never fails the reconnect.
 */
export async function resumeTriggersAfterCredentialReconnect(
  accountId: string,
  userId: string,
  now: Date
): Promise<void> {
  try {
    const candidates = await db
      .select({ id: webhook.id, workflowId: workflow.id, workspaceId: workflow.workspaceId })
      .from(webhook)
      .innerJoin(workflow, eq(workflow.id, webhook.workflowId))
      .innerJoin(credential, eq(credential.id, sql`${webhook.providerConfig}->>'credentialId'`))
      .leftJoin(
        workflowDeploymentVersion,
        and(
          eq(workflowDeploymentVersion.workflowId, workflow.id),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
      .where(
        and(
          offForRevokedAccount,
          eq(credential.accountId, accountId),
          eq(workflow.isDeployed, true),
          isNull(workflow.archivedAt),
          or(
            eq(webhook.deploymentVersionId, workflowDeploymentVersion.id),
            and(isNull(workflowDeploymentVersion.id), isNull(webhook.deploymentVersionId))
          )
        )
      )
    if (candidates.length === 0) return

    const workspaceIds = [
      ...new Set(candidates.flatMap((row) => (row.workspaceId ? [row.workspaceId] : []))),
    ]
    const workspaceAllowed = await Promise.all(
      workspaceIds.map((workspaceId) => mayEnableTriggersIn(userId, workspaceId))
    )
    const allowedWorkspaces = new Set(workspaceIds.filter((_, index) => workspaceAllowed[index]))
    const permitted = candidates.filter(
      (row) => row.workspaceId && allowedWorkspaces.has(row.workspaceId)
    )
    const workflowIds = [...new Set(permitted.map((row) => row.workflowId))]
    const workflowUnlocked = await Promise.all(workflowIds.map(isWorkflowUnlocked))
    const unlockedWorkflows = new Set(workflowIds.filter((_, index) => workflowUnlocked[index]))
    const webhookIds = permitted
      .filter((row) => unlockedWorkflows.has(row.workflowId))
      .map((row) => row.id)
    if (webhookIds.length === 0) return

    const resumed = await db
      .update(webhook)
      .set(enabledWebhookValues(now))
      .where(and(inArray(webhook.id, webhookIds), offForRevokedAccount))
      .returning({ id: webhook.id, workflowId: webhook.workflowId, provider: webhook.provider })

    const workspaceByWebhook = new Map(candidates.map((row) => [row.id, row.workspaceId]))
    for (const row of resumed) {
      const provider = row.provider || 'generic'
      recordAudit({
        workspaceId: workspaceByWebhook.get(row.id) ?? null,
        actorId: userId,
        action: AuditAction.WEBHOOK_UPDATED,
        resourceType: AuditResourceType.WEBHOOK,
        resourceId: row.id,
        resourceName: provider,
        description: `Enabled ${provider} webhook after its account was reconnected`,
        metadata: { workflowId: row.workflowId, enabled: true, provider },
      })
    }
    logger.info('Turned triggers back on after their account was reconnected', {
      accountId,
      resumedCount: resumed.length,
      keptOffCount: candidates.length - resumed.length,
    })
  } catch (error) {
    logger.error('Failed to turn triggers back on after their account was reconnected', {
      accountId,
      error,
    })
  }
}
