import { ADMIN_API_ACTOR_ID, AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { adminOrganizationOperations } from '@/lib/admin/organizations/operations'
import {
  asPersonalOrganizationRefusal,
  requireAdminTeamOrganization,
} from '@/lib/admin/organizations/personal'
import type { ContractBody } from '@/lib/api/contracts/types'
import type {
  adminV1UpdateOrganizationDataRetentionContract,
  adminV1UpdateOrganizationSessionPolicyContract,
} from '@/lib/api/contracts/v1/admin/organizations'
import { eagerClampOrgSessions, invalidateSessionPolicyCache } from '@/lib/auth/session-policy'
import {
  isOrganizationFeatureEntitled,
  organizationFeatureRefusal,
} from '@/lib/billing/core/subscription'
import { isSessionPoliciesEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { saveDataRetention } from '@/lib/organizations/data-retention'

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
    await requireAdminTeamOrganization(organizationId)
    const { organizationName } = await saveDataRetention(organizationId, settings, {
      meetingsEnabled: await isMeetingsEnabled(organizationId),
    }).catch((error: unknown) => {
      throw asPersonalOrganizationRefusal(error)
    })

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_UPDATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: organizationName,
      description: `Admin API updated data retention for "${organizationName}"`,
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
    const existing = await requireAdminTeamOrganization(organizationId)

    /**
     * Same entitlement gate the settings UI applies: with the feature off `getSessionPolicy`
     * resolves to no-op, so a stored policy would be inert and the eager clamp undone.
     */
    const entitled = await isOrganizationFeatureEntitled(organizationId, isSessionPoliciesEnabled)
    if (!entitled) {
      throw new OrchestrationError(
        'forbidden',
        await organizationFeatureRefusal(organizationId, {
          feature: 'Session policies',
          enterprise: 'Session policies are available on Enterprise plans only',
          disabled:
            'Session policies are disabled. Set ENTERPRISE_ENABLED or SESSION_POLICIES_ENABLED to enable them.',
        })
      )
    }

    const merged = {
      maxSessionHours: policy.maxSessionHours,
      idleTimeoutHours: policy.idleTimeoutHours,
    }

    /** The policy and the clamp of issued sessions commit together. */
    const updated = await db
      .transaction(async (tx) => {
        const [row] = await tx
          .update(organization)
          .set({
            sessionPolicySettings: merged,
            updatedAt: new Date(),
          })
          .where(eq(organization.id, organizationId))
          .returning({ id: organization.id })
        if (!row) return null
        await eagerClampOrgSessions(organizationId, merged, tx)
        return row
      })
      .catch((error: unknown) => {
        throw asPersonalOrganizationRefusal(error)
      })
    if (!updated) throw new OrchestrationError('not_found', 'Organization not found')

    invalidateSessionPolicyCache(organizationId)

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
