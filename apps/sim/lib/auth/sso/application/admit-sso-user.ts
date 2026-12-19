import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  account,
  foldedEmail,
  invitation,
  member,
  type MemberSeatClass,
  permissions,
  scimConnection,
  ssoProvider,
  user,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isEmailInSSODomain } from '@sim/utils/sso-domain'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import {
  endAccessFromBeforeVerification,
  type EndedAccess,
  type HeldSignInMethods,
  lockUnverifiedEmail,
  rememberEndedAccess,
  withProvingAccount,
} from '@/lib/auth/first-verification'
import { applySessionPolicyToNewMember } from '@/lib/auth/session-policy'
import { ssoJitAdmissionOperation } from '@/lib/auth/sso/application/operations'
import { syncUsageLimitsFromSubscription } from '@/lib/billing/core/usage'
import {
  acquireOrganizationUserMutationLocks,
  ensureUserInOrganizationTx,
} from '@/lib/billing/organizations/membership'
import { resolveOrganizationSeatPolicyTx } from '@/lib/billing/organizations/seat-policy'
import { reconcileOrganizationSeats } from '@/lib/billing/organizations/seats'
import { assertOperationPrincipal, type OperationUseCase } from '@/lib/core/application/operation'
import { captureServerEvent } from '@/lib/posthog/server'
import { isScimEntitledForOrganization } from '@/ee/scim/lib/entitlement'

const logger = createLogger('SsoJitAdmission')

export interface SsoJitAdmissionInput {
  providerId: string
  /** The account's sign-in methods this browser holds, which a first verification keeps. */
  heldSignInMethods?: HeldSignInMethods
}

export type SsoJitAdmissionResult =
  | {
      kind: 'provisioned' | 'already-member'
      organizationId: string
      memberId: string
    }
  | {
      kind: 'provisioning-disabled' | 'organization-not-bound'
      organizationId: string | null
    }
  | {
      kind: 'pending-invitation' | 'external-collaborator'
      organizationId: string
    }
  | {
      kind: 'denied'
      reason:
        | 'account-not-linked'
        | 'admission-failed'
        | 'domain-mismatch'
        | 'organization-conflict'
        | 'provider-not-trusted'
        | 'provider-not-found'
        | 'seats-unavailable'
        | 'user-not-found'
    }

interface SuccessfulAdmission {
  result: SsoJitAdmissionResult
  providerId: string
  userName?: string
  userEmail?: string
  /** The class a provisioned member joined with. */
  seatClass?: MemberSeatClass
  organizationSubscriptionId?: string
  endedAccess?: EndedAccess
}

async function runAdmissionTransaction(
  { userId, sessionId }: SessionPrincipal,
  { providerId, heldSignInMethods = [] }: SsoJitAdmissionInput
): Promise<SuccessfulAdmission> {
  return db.transaction(async (tx) => {
    const [scope] = await tx
      .select({ id: ssoProvider.id, organizationId: ssoProvider.organizationId })
      .from(ssoProvider)
      .where(eq(ssoProvider.providerId, providerId))
      .limit(1)
    if (!scope) {
      return { providerId, result: { kind: 'denied', reason: 'provider-not-found' } }
    }
    /**
     * Shared: a sign-in decides only this person's standing, and everything organization-wide it
     * reads is written under the exclusive lock. A rollout signs a whole organization in at
     * once, and one person's sign-in must not wait on everyone else's.
     */
    if (scope.organizationId) {
      await acquireOrganizationUserMutationLocks(tx, {
        userId,
        organizationIds: [scope.organizationId],
        organizationLock: 'shared',
      })
    }
    const [provider] = await tx
      .select({
        id: ssoProvider.id,
        domain: ssoProvider.domain,
        domainVerified: ssoProvider.domainVerified,
        jitProvisioningEnabled: ssoProvider.jitProvisioningEnabled,
        jitSeatClass: ssoProvider.jitSeatClass,
        organizationId: ssoProvider.organizationId,
      })
      .from(ssoProvider)
      .where(and(eq(ssoProvider.id, scope.id), eq(ssoProvider.providerId, providerId)))
      .limit(1)
      .for('share')

    if (!provider || provider.organizationId !== scope.organizationId) {
      return { providerId, result: { kind: 'denied', reason: 'provider-not-found' } }
    }
    if (!provider.domainVerified) {
      return { providerId, result: { kind: 'denied', reason: 'provider-not-trusted' } }
    }

    const [[userRow], [linkedAccount]] = await Promise.all([
      tx
        .select({
          id: user.id,
          email: user.email,
          name: user.name,
          emailVerified: user.emailVerified,
        })
        .from(user)
        .where(eq(user.id, userId))
        .limit(1),
      tx
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, providerId)))
        .limit(1),
    ])

    if (!userRow) {
      return { providerId, result: { kind: 'denied', reason: 'user-not-found' } }
    }
    if (!linkedAccount) {
      return { providerId, result: { kind: 'denied', reason: 'account-not-linked' } }
    }
    if (!isEmailInSSODomain(userRow.email, provider.domain)) {
      return { providerId, result: { kind: 'denied', reason: 'domain-mismatch' } }
    }

    /**
     * `trustEmailVerified` stays off, so Better Auth always stores an SSO user as
     * unverified. Signing in through a linked provider on a DNS-verified domain
     * that matches the address is the ownership proof, and without it SSO- and
     * SCIM-created users can never connect accounts. The first such proof ends the
     * access the account gave before it, except the session this sign-in created.
     */
    let endedAccess: EndedAccess | undefined
    if (!userRow.emailVerified && (await lockUnverifiedEmail(tx, userId)) === userRow.email) {
      await tx
        .update(user)
        .set({ emailVerified: true, updatedAt: new Date() })
        .where(eq(user.id, userId))
      endedAccess = await endAccessFromBeforeVerification(tx, userId, {
        methods: await withProvingAccount(tx, linkedAccount.id, heldSignInMethods),
        sessionId,
      })
    }

    const attribution = {
      providerId,
      userName: userRow.name,
      userEmail: userRow.email,
      endedAccess,
    }
    if (!provider.organizationId) {
      return {
        ...attribution,
        result: { kind: 'organization-not-bound', organizationId: null },
      }
    }

    /**
     * An organization whose directory is the only way in has said so on its
     * SCIM connection; a first sign-in must not create a membership the directory
     * did not ask for and will not know about.
     */
    const [directoryOnly] = await tx
      .select({ id: scimConnection.id })
      .from(scimConnection)
      .where(
        and(
          eq(scimConnection.organizationId, provider.organizationId),
          eq(scimConnection.status, 'active'),
          sql`coalesce((${scimConnection.settings} ->> 'disableJit')::boolean, false) = true`
        )
      )
      .limit(1)

    /** A directory that can no longer sync (plan lapsed, feature off) no longer owns the door either. */
    const directoryOwnsAdmission =
      Boolean(directoryOnly) && (await isScimEntitledForOrganization(provider.organizationId, tx))

    if (!provider.jitProvisioningEnabled || directoryOwnsAdmission) {
      const [sameOrganization] = await tx
        .select({ id: member.id })
        .from(member)
        .where(and(eq(member.userId, userId), eq(member.organizationId, provider.organizationId)))
        .limit(1)
      if (sameOrganization) {
        return {
          ...attribution,
          result: {
            kind: 'already-member',
            organizationId: provider.organizationId,
            memberId: sameOrganization.id,
          },
        }
      }
      return {
        ...attribution,
        result: {
          kind: 'provisioning-disabled',
          organizationId: provider.organizationId,
        },
      }
    }

    const memberships = await tx
      .select({ id: member.id, organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, userId))

    const sameOrganization = memberships.find(
      (membership) => membership.organizationId === provider.organizationId
    )
    if (sameOrganization) {
      return {
        ...attribution,
        result: {
          kind: 'already-member',
          organizationId: provider.organizationId,
          memberId: sameOrganization.id,
        },
      }
    }

    const normalizedEmail = normalizeEmail(userRow.email)
    const [[pendingInvitation], [externalPermission]] = await Promise.all([
      tx
        .select({ id: invitation.id })
        .from(invitation)
        .where(
          and(
            eq(invitation.organizationId, provider.organizationId),
            eq(invitation.status, 'pending'),
            gt(invitation.expiresAt, new Date()),
            eq(foldedEmail(invitation.email), normalizedEmail)
          )
        )
        .limit(1),
      tx
        .select({ id: permissions.id })
        .from(permissions)
        .innerJoin(
          workspace,
          and(eq(permissions.entityType, 'workspace'), eq(permissions.entityId, workspace.id))
        )
        .where(
          and(
            eq(permissions.userId, userId),
            eq(workspace.organizationId, provider.organizationId),
            isNull(workspace.archivedAt)
          )
        )
        .limit(1),
    ])

    if (pendingInvitation) {
      return {
        ...attribution,
        result: {
          kind: 'pending-invitation',
          organizationId: provider.organizationId,
        },
      }
    }
    if (externalPermission) {
      return {
        ...attribution,
        result: {
          kind: 'external-collaborator',
          organizationId: provider.organizationId,
        },
      }
    }
    if (memberships.length > 0) {
      return {
        ...attribution,
        result: { kind: 'denied', reason: 'organization-conflict' },
      }
    }

    const seatPolicy = await resolveOrganizationSeatPolicyTx(tx, provider.organizationId, 'shared')
    const membershipResult = await ensureUserInOrganizationTx(tx, {
      userId,
      organizationId: provider.organizationId,
      role: 'member',
      seatClass: provider.jitSeatClass,
      organizationLock: 'shared',
      ...seatPolicy,
    })

    if (!membershipResult.success || !membershipResult.memberId) {
      const reason =
        membershipResult.failureCode === 'already-in-other-organization'
          ? 'organization-conflict'
          : membershipResult.failureCode === 'no-seats-available'
            ? 'seats-unavailable'
            : membershipResult.failureCode === 'user-not-found'
              ? 'user-not-found'
              : 'admission-failed'
      return { ...attribution, result: { kind: 'denied', reason } }
    }

    return {
      ...attribution,
      seatClass: provider.jitSeatClass,
      ...(seatPolicy.organizationSubscriptionId
        ? { organizationSubscriptionId: seatPolicy.organizationSubscriptionId }
        : {}),
      result: {
        kind: membershipResult.alreadyMember ? 'already-member' : 'provisioned',
        organizationId: provider.organizationId,
        memberId: membershipResult.memberId,
      },
    }
  })
}

async function runProvisioningPostCommitEffects(
  userId: string,
  admission: SuccessfulAdmission
): Promise<void> {
  if (admission.result.kind !== 'provisioned') return

  const organizationId = admission.result.organizationId
  await applySessionPolicyToNewMember(userId, organizationId)

  try {
    recordAudit({
      workspaceId: null,
      actorId: userId,
      actorName: admission.userName,
      actorEmail: admission.userEmail,
      action: AuditAction.ORG_MEMBER_ADDED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      description: 'Joined organization as member through SSO just-in-time provisioning',
      metadata: {
        memberId: admission.result.memberId,
        memberRole: 'member',
        seatClass: admission.seatClass,
        operation: ssoJitAdmissionOperation.id,
        source: 'sso_jit',
        providerId: admission.providerId,
      },
    })
    captureServerEvent(
      userId,
      'org_member_added',
      {
        organization_id: organizationId,
        member_role: 'member',
      },
      { groups: { organization: organizationId } }
    )
  } catch (error) {
    logger.error('Failed to record SSO JIT admission telemetry', {
      userId,
      organizationId,
      error,
    })
  }

  try {
    await reconcileOrganizationSeats({
      organizationId,
      reason: 'sso-jit-member-added',
      actor: { userId, audit: { actorId: userId } },
      ...(admission.organizationSubscriptionId
        ? { subscriptionId: admission.organizationSubscriptionId }
        : {}),
    })
  } catch (error) {
    logger.error('Failed to reconcile organization seats after SSO JIT admission', {
      userId,
      organizationId,
      error,
    })
  }

  try {
    await syncUsageLimitsFromSubscription(userId)
  } catch (error) {
    logger.error('Failed to sync usage limits after SSO JIT admission', {
      userId,
      organizationId,
      error,
    })
  }
}

export const admitSsoUser: OperationUseCase<
  typeof ssoJitAdmissionOperation,
  SsoJitAdmissionInput,
  SsoJitAdmissionResult
> = {
  operation: ssoJitAdmissionOperation,
  async execute({ principal, input }) {
    assertOperationPrincipal(principal, ssoJitAdmissionOperation)
    const admission = await runAdmissionTransaction(principal, input)
    if (admission.endedAccess) await rememberEndedAccess(admission.endedAccess)
    await runProvisioningPostCommitEffects(principal.userId, admission)
    return admission.result
  },
}
