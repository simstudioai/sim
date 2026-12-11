import { ADMIN_API_ACTOR_ID, AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { type DataRetentionSettings, organization } from '@sim/db/schema'
import { eq, sql } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { adminOrganizationOperations } from '@/lib/admin/organizations/operations'
import { requireAdminOrganization } from '@/lib/admin/records'
import type { ContractBody } from '@/lib/api/contracts/types'
import type {
  adminV1UpdateOrganizationDataRetentionContract,
  adminV1UpdateOrganizationSessionPolicyContract,
} from '@/lib/api/contracts/v1/admin/organizations'
import { invalidateSecurityPolicyVersionCache } from '@/lib/auth/security-policy'
import { eagerClampOrgSessions, invalidateSessionPolicyCache } from '@/lib/auth/session-policy'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import { getForeignWorkspaceTargetsReason } from '@/lib/billing/retention'
import { isBillingEnabled, isSessionPoliciesEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'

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
    const existing = await requireAdminOrganization(organizationId, {
      name: organization.name,
      dataRetentionSettings: organization.dataRetentionSettings,
    })

    const merged: DataRetentionSettings = { ...(existing.dataRetentionSettings ?? {}) }
    if (settings.logRetentionHours !== undefined) {
      merged.logRetentionHours = settings.logRetentionHours
    }
    if (settings.softDeleteRetentionHours !== undefined) {
      merged.softDeleteRetentionHours = settings.softDeleteRetentionHours
    }
    if (settings.taskCleanupHours !== undefined) merged.taskCleanupHours = settings.taskCleanupHours
    if (settings.fileVersionRetentionHours !== undefined) {
      merged.fileVersionRetentionHours = settings.fileVersionRetentionHours
    }
    if (settings.piiRedaction !== undefined) merged.piiRedaction = settings.piiRedaction
    if (settings.retentionOverrides !== undefined) {
      merged.retentionOverrides = settings.retentionOverrides
    }

    /**
     * Same ownership check the settings UI applies: neither `workspaceId` field is a foreign key,
     * so without it an override could name another organization's workspace.
     */
    const foreignTargetsReason = await getForeignWorkspaceTargetsReason({
      organizationId,
      retentionOverrides: settings.retentionOverrides,
      piiRedaction: settings.piiRedaction,
    })
    if (foreignTargetsReason) throw new OrchestrationError('validation', foreignTargetsReason)

    await db
      .update(organization)
      .set({ dataRetentionSettings: merged, updatedAt: new Date() })
      .where(eq(organization.id, organizationId))

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_UPDATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: existing.name,
      description: `Admin API updated data retention for "${existing.name}"`,
      metadata: { fields: Object.keys(settings) },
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
    const existing = await requireAdminOrganization(organizationId, { name: organization.name })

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

    /** The policy, the version bump, and the clamp of issued sessions commit together. */
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(organization)
        .set({
          sessionPolicySettings: merged,
          securityPolicyVersion: sql`${organization.securityPolicyVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(organization.id, organizationId))
        .returning({ id: organization.id })
      if (!row) return null
      await eagerClampOrgSessions(organizationId, merged, tx)
      return row
    })
    if (!updated) throw new OrchestrationError('not_found', 'Organization not found')

    invalidateSessionPolicyCache(organizationId)
    invalidateSecurityPolicyVersionCache(organizationId)

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_SESSION_POLICY_UPDATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: existing.name,
      description: `Admin API updated the session policy for "${existing.name}"`,
      metadata: { changes: policy },
      request,
    })

    return settingsUpdated(organizationId)
  }
)
