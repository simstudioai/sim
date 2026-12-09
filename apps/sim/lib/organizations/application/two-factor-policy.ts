import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, organization, session, user } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { OrganizationTwoFactorPolicy } from '@/lib/api/contracts/organization'
import { revokeOAuthGrantsForUsers } from '@/lib/auth/oauth-access-token'
import { invalidateSecurityPolicyVersionCache } from '@/lib/auth/security-policy'
import { invalidateTwoFactorPolicyCache } from '@/lib/auth/two-factor/policy'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import { recordProjectedUseCaseAuditEntries } from '@/lib/core/application/authorized-workspace-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { defineOrganizationConfigurationUseCase } from '@/lib/organizations/application/authorized-configuration-use-case'
import { organizationSecurityOperations } from '@/lib/organizations/application/operations'

interface OrganizationInput {
  organizationId: string
}

interface SetTwoFactorPolicyInput extends OrganizationInput {
  requireTwoFactor: boolean
}

function principalUserId(principal: Principal): string | null {
  return 'userId' in principal && typeof principal.userId === 'string' ? principal.userId : null
}

/**
 * The setting, the caller's own enrollment and — for owners and admins only — how many members
 * have not enrolled. Who has and has not set up two-factor is not every member's business.
 */
async function loadPolicy(
  organizationId: string,
  viewerUserId: string | null,
  viewerIsAdministrator: boolean
): Promise<OrganizationTwoFactorPolicy & { organizationName: string }> {
  const [org] = await db
    .select({ name: organization.name, requireTwoFactor: organization.requireTwoFactor })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  if (!org) throw new OrchestrationError('not_found', 'Organization not found')

  const [[unenrolled], [viewer], isEntitled] = await Promise.all([
    viewerIsAdministrator
      ? db
          .select({ total: count() })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(and(eq(member.organizationId, organizationId), eq(user.twoFactorEnabled, false)))
      : Promise.resolve([]),
    viewerUserId
      ? db
          .select({ enabled: user.twoFactorEnabled })
          .from(user)
          .where(eq(user.id, viewerUserId))
          .limit(1)
      : Promise.resolve([]),
    /** Read fresh rather than through the sign-in cache: an admin is waiting on this answer. */
    isOrganizationFeatureEntitled(organizationId, true),
  ])

  return {
    organizationName: org.name,
    requireTwoFactor: org.requireTwoFactor,
    isEntitled,
    /** The same terms sign-in checks, so the surface reports what is actually enforced. */
    isEnforced: org.requireTwoFactor && isEntitled,
    membersWithoutTwoFactor: viewerIsAdministrator ? (unenrolled?.total ?? 0) : null,
    viewerHasTwoFactor: viewer?.enabled === true,
  }
}

function present({ organizationName: _name, ...policy }: Awaited<ReturnType<typeof loadPolicy>>) {
  return policy
}

export const readOrganizationTwoFactorPolicy = defineOrganizationConfigurationUseCase({
  operation: organizationSecurityOperations.readTwoFactorPolicy,
  async execute({ principal, input, context }) {
    return present(
      await loadPolicy(
        input.organizationId,
        principalUserId(principal),
        isOrgAdminRole(context.role)
      )
    )
  },
})

/**
 * Turns the organization's two-factor requirement on or off. Turning it on signs out every member
 * who has not set up two-factor, so the requirement holds from now rather than from each member's
 * next sign-in; they are asked to enroll when they sign back in. Platform-admin impersonation
 * sessions are left alone, as the organization-wide revoke leaves them.
 */
export const setOrganizationTwoFactorPolicy = defineOrganizationConfigurationUseCase({
  operation: organizationSecurityOperations.setTwoFactorPolicy,
  administratorError:
    'Forbidden - Only organization owners and admins can change the two-factor requirement',
  async execute({
    principal,
    input,
    request,
  }: {
    principal: Principal
    input: SetTwoFactorPolicyInput
    request?: OrchestrationRequestContext
  }) {
    const actorUserId = principalUserId(principal)
    if (principal.kind !== 'session' || !actorUserId) {
      throw new OrchestrationError('forbidden', 'A current browser session is required')
    }

    if (input.requireTwoFactor) {
      /**
       * Only turning it on needs Enterprise. Turning it off stays possible after a downgrade, so
       * the stored setting never resumes enforcing on its own when the plan comes back.
       */
      if (!(await isOrganizationFeatureEntitled(input.organizationId, true))) {
        throw new ForbiddenOperationError(
          'ENTERPRISE_PLAN_REQUIRED',
          'Requiring two-factor authentication is available on Enterprise plans only'
        )
      }
      const [actor] = await db
        .select({ enabled: user.twoFactorEnabled })
        .from(user)
        .where(eq(user.id, actorUserId))
        .limit(1)
      if (actor?.enabled !== true) {
        throw new OrchestrationError(
          'conflict',
          'Set up two-factor authentication on your own account before requiring it'
        )
      }
    }

    /**
     * Sessions and OAuth grants (MCP clients and other connected apps act through a member's
     * sign-in) end together, so a member without two-factor keeps no interactive access. Personal
     * API keys are credentials of their own and keep working.
     */
    const { organizationName, revokedSessions } = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(organization)
        .set({
          requireTwoFactor: input.requireTwoFactor,
          securityPolicyVersion: sql`${organization.securityPolicyVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(organization.id, input.organizationId))
        .returning({ name: organization.name })
      if (!updated) throw new OrchestrationError('not_found', 'Organization not found')
      const committed = { organizationName: updated.name, revokedSessions: 0 }
      if (!input.requireTwoFactor) return committed

      const unenrolled = await tx
        .select({ userId: member.userId })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(
          and(eq(member.organizationId, input.organizationId), eq(user.twoFactorEnabled, false))
        )
      const userIds = unenrolled.map((row) => row.userId)
      if (userIds.length === 0) return committed
      const revoked = await tx
        .delete(session)
        .where(and(inArray(session.userId, userIds), isNull(session.impersonatedBy)))
        .returning({ id: session.id })
      await revokeOAuthGrantsForUsers(userIds, tx)
      return { ...committed, revokedSessions: revoked.length }
    })

    invalidateTwoFactorPolicyCache(input.organizationId)
    invalidateSecurityPolicyVersionCache(input.organizationId)

    /**
     * Recorded from the committed values before the read-back below, so a failure there cannot
     * leave a change that signed members out without an audit entry.
     */
    recordProjectedUseCaseAuditEntries(
      organizationSecurityOperations.setTwoFactorPolicy,
      null,
      principal,
      request,
      [
        {
          action: AuditAction.ORGANIZATION_TWO_FACTOR_POLICY_UPDATED,
          resourceType: AuditResourceType.ORGANIZATION,
          resourceId: input.organizationId,
          resourceName: organizationName,
          description: input.requireTwoFactor
            ? 'Required two-factor authentication'
            : 'Stopped requiring two-factor authentication',
          metadata: { requireTwoFactor: input.requireTwoFactor, revokedSessions },
        },
      ],
      input.organizationId
    )

    const policy = await loadPolicy(input.organizationId, actorUserId, true)
    return { ...policy, revokedSessions }
  },
})
