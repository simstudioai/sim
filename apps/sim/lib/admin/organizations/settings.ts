import {
  ADMIN_API_ACTOR_ID,
  AuditAction,
  auditChanges,
  AuditResourceType,
  recordAudit,
} from '@sim/audit'
import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { adminOrganizationOperations } from '@/lib/admin/organizations/operations'
import { requireAdminOrganization } from '@/lib/admin/records'
import type { ContractBody } from '@/lib/api/contracts/types'
import type {
  adminV1UpdateOrganizationDataRetentionContract,
  adminV1UpdateOrganizationSessionPolicyContract,
} from '@/lib/api/contracts/v1/admin/organizations'
import { eagerClampOrgSessions, invalidateSessionPolicyCache } from '@/lib/auth/session-policy'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { isBillingEnabled, isSessionPoliciesEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { saveDataRetention } from '@/lib/organizations/data-retention'
import { MEMBER_WORKSPACE_BACKFILL_EVENT } from '@/lib/workspaces/member-workspaces/events'

const settingsUpdated = (organizationId: string) => ({
  data: { success: true as const, organizationId },
})

export const updateAdminOrganizationDataRetention = defineAdminUseCase(
  adminOrganizationOperations.updateDataRetention,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{
    organizationId: string
    settings: ContractBody<typeof adminV1UpdateOrganizationDataRetentionContract>
  }>) => {
    const { organizationId, settings } = input
    const { organizationName, auditedChanges } = await saveDataRetention(organizationId, settings, {
      meetingsEnabled: await isMeetingsEnabled(organizationId),
    })

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_UPDATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: organizationName,
      description: `Admin API updated data retention for "${organizationName}"`,
      metadata: { changes: auditedChanges },
      request,
    })

    return settingsUpdated(organizationId)
  }
)

export const updateAdminOrganizationSessionPolicy = defineAdminUseCase(
  adminOrganizationOperations.updateSessionPolicy,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{
    organizationId: string
    policy: ContractBody<typeof adminV1UpdateOrganizationSessionPolicyContract>
  }>) => {
    const { organizationId, policy } = input
    const existing = await requireAdminOrganization(organizationId, {
      name: organization.name,
    })

    /**
     * Same entitlement gate the settings UI applies: with the feature off `getSessionPolicy`
     * resolves to no-op, so a stored policy would be inert and the eager clamp undone.
     */
    const entitled = await isOrganizationFeatureEntitled(organizationId, isSessionPoliciesEnabled)
    if (!entitled) {
      throw new OrchestrationError(
        'forbidden',
        isBillingEnabled
          ? 'Session policies are available on Enterprise plans only'
          : 'Session policies are disabled. Set ENTERPRISE_ENABLED or SESSION_POLICIES_ENABLED to enable them.'
      )
    }

    const merged = {
      maxSessionHours: policy.maxSessionHours,
      idleTimeoutHours: policy.idleTimeoutHours,
    }

    /** The policy and the clamp of issued sessions commit together. */
    const previous = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ sessionPolicySettings: organization.sessionPolicySettings })
        .from(organization)
        .where(eq(organization.id, organizationId))
        .limit(1)
        .for('no key update')
      if (!row) return null
      await tx
        .update(organization)
        .set({
          sessionPolicySettings: merged,
          updatedAt: new Date(),
        })
        .where(eq(organization.id, organizationId))
      await eagerClampOrgSessions(organizationId, merged, tx)
      return row
    })
    if (!previous) throw new OrchestrationError('not_found', 'Organization not found')

    invalidateSessionPolicyCache(organizationId)

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_SESSION_POLICY_UPDATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: existing.name,
      description: `Admin API updated the session policy for "${existing.name}"`,
      metadata: { changes: auditChanges({ ...previous.sessionPolicySettings }, merged) },
      request,
    })

    return settingsUpdated(organizationId)
  }
)

export const updateAdminOrganizationMemberWorkspaces = defineAdminUseCase(
  adminOrganizationOperations.updateMemberWorkspaces,
  async ({ input, request }: AdminUseCaseArgs<{ organizationId: string; enabled: boolean }>) => {
    const { organizationId, enabled } = input
    const existing = await requireAdminOrganization(organizationId, {
      name: organization.name,
    })

    /**
     * The setting and the backfill that applies it to existing members commit together, under the
     * lock every join holds while it reads the setting: a member joining meanwhile is either
     * queued by their join or walked by the backfill. Creation itself rechecks the plan, so a
     * downgrade that lands after this commit creates nothing.
     */
    const previous = await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      if (
        enabled &&
        !(await isOrganizationFeatureEntitled(organizationId, true, tx, { onError: 'throw' }))
      ) {
        throw new OrchestrationError(
          'forbidden',
          'Member workspaces are available on Enterprise plans only'
        )
      }
      const [current] = await tx
        .select({ memberWorkspacesEnabled: organization.memberWorkspacesEnabled })
        .from(organization)
        .where(eq(organization.id, organizationId))
        .limit(1)
      if (!current) throw new OrchestrationError('not_found', 'Organization not found')
      await tx
        .update(organization)
        .set({ memberWorkspacesEnabled: enabled, updatedAt: new Date() })
        .where(eq(organization.id, organizationId))
      if (enabled) {
        /**
         * Always a fresh walk from the first member: a pending walk's cursor may already be past
         * members it skipped while the setting was off. Walks read only members still missing a
         * workspace, so an overlapping one costs little.
         */
        await enqueueOutboxEvent(tx, MEMBER_WORKSPACE_BACKFILL_EVENT, { organizationId })
      }
      return current
    })

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_UPDATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: existing.name,
      description: `Admin API turned member workspaces ${enabled ? 'on' : 'off'} for "${existing.name}"`,
      metadata: {
        changes: auditChanges(
          { memberWorkspacesEnabled: previous.memberWorkspacesEnabled },
          { memberWorkspacesEnabled: enabled }
        ),
      },
      request,
    })

    return settingsUpdated(organizationId)
  }
)
