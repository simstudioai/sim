import { db } from '@sim/db'
import {
  type CredentialGroupOptionConfig,
  credentialGroup,
  credentialGroupEnrollment,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq, or } from 'drizzle-orm'
import {
  INVITATION_TTL_MS,
  isEnrollmentRequestExpired,
  isEnrollmentRevoked,
} from '@/lib/credential-groups/enrollment-lifecycle'
import {
  findOrCreateUnissuedEnrollment,
  lockCredentialGroupEnrollmentLifecycle,
} from '@/lib/credential-groups/enrollments'
import { insertEnrollmentLink } from '@/lib/credential-groups/links'
import { isCredentialGroupEmailVerified } from '@/lib/credential-groups/verified-email'

/**
 * Reads and writes for the secret-free connect URL. The decision of what a signed-in person may
 * do lives in the connect use case; these functions only load what it decides on and, once it
 * has decided, mint the person's link.
 */

type EnrollmentRow = typeof credentialGroupEnrollment.$inferSelect

interface CredentialGroupConnectSubject {
  viewer: { email: string; emailVerified: boolean }
  group: {
    id: string
    workspaceId: string | null
    organizationId: string | null
    status: 'active' | 'disabled'
    options: CredentialGroupOptionConfig[]
    organizationName: string
  }
  enrollment: Pick<
    EnrollmentRow,
    'id' | 'email' | 'userId' | 'status' | 'revokedAt' | 'invitationExpiresAt'
  > | null
}

/**
 * Loads the group a public connect URL names and the enrollment that belongs to the signed-in
 * person: the one bound to them, else the one invited at their email. Null for an unknown
 * public ID or user. Authorizes nothing; the connect use case decides what the person may do.
 */
export async function loadCredentialGroupConnectSubject(input: {
  publicId: string
  userId: string
}): Promise<CredentialGroupConnectSubject | null> {
  const [viewer] = await db
    .select({ email: user.email, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, input.userId))
    .limit(1)
  if (!viewer) return null
  const [group] = await db
    .select({
      id: credentialGroup.id,
      workspaceId: credentialGroup.workspaceId,
      organizationId: credentialGroup.organizationId,
      status: credentialGroup.status,
      options: credentialGroup.options,
      organizationName: organization.name,
      workspaceName: workspace.name,
    })
    .from(credentialGroup)
    .leftJoin(workspace, eq(workspace.id, credentialGroup.workspaceId))
    .leftJoin(organization, eq(organization.id, credentialGroup.organizationId))
    .where(eq(credentialGroup.publicId, input.publicId))
    .limit(1)
  if (!group) return null
  const enrollments = await db
    .select({
      id: credentialGroupEnrollment.id,
      email: credentialGroupEnrollment.email,
      userId: credentialGroupEnrollment.userId,
      status: credentialGroupEnrollment.status,
      revokedAt: credentialGroupEnrollment.revokedAt,
      invitationExpiresAt: credentialGroupEnrollment.invitationExpiresAt,
    })
    .from(credentialGroupEnrollment)
    .where(
      and(
        eq(credentialGroupEnrollment.credentialGroupId, group.id),
        or(
          eq(credentialGroupEnrollment.userId, input.userId),
          eq(credentialGroupEnrollment.email, normalizeEmail(viewer.email))
        )
      )
    )
    .limit(2)
  const enrollment =
    enrollments.find((candidate) => candidate.userId === input.userId) ?? enrollments[0] ?? null
  const { workspaceName, organizationName, ...rest } = group
  return {
    viewer,
    group: { ...rest, organizationName: organizationName ?? workspaceName ?? '' },
    enrollment,
  }
}

/** Who the connect link is for and which enrollment it opens. */
export type CredentialGroupConnectLinkTarget =
  /** An enrollment the person already holds: bound to them, or requested at their email. */
  | { kind: 'enrollment'; enrollmentId: string }
  /**
   * An organization member's own request that expired unanswered: as a member may enroll
   * themselves, the link renews it instead of creating another.
   */
  | { kind: 'renew_expired_enrollment'; enrollmentId: string }
  /** An organization member with no enrollment, who asked to connect. */
  | { kind: 'self_enrollment' }

type IssuedCredentialGroupConnectLink =
  | {
      issued: true
      token: string
      enrollmentId: string
      /** The enrollment was created for this link. */
      created: boolean
      /** The person was bound to the enrollment by this link. */
      bound: boolean
      /** An expired request was renewed for this link. */
      renewed: boolean
    }
  | { issued: false; reason: 'revoked' | 'expired' | 'unavailable' }

/**
 * Mints a short-lived link focused on one account option and, in the same transaction, creates
 * the member's enrollment when they enroll themselves and binds the signed-in person to an
 * unbound one, renewing an expired request a member may answer. The enrollment's lifecycle lock serializes it with revocation, so a revocation that
 * commits first is reported as `revoked` and a later one kills the new link. Inserts a link row
 * only: an existing enrollment's issuer, timestamps, status and legacy token column stay as they
 * are.
 *
 * The caller has already decided the person may connect; this re-checks, under the lock, only what
 * may have changed since: revocation, expiry, the group still being active, the binding, and that
 * the person's verified email still matches an unbound enrollment.
 */
export async function issueCredentialGroupConnectLink(input: {
  credentialGroupId: string
  userId: string
  optionId: string
  target: CredentialGroupConnectLinkTarget
}): Promise<IssuedCredentialGroupConnectLink> {
  return db.transaction(async (tx) => {
    const now = new Date()
    const [viewer] = await tx
      .select({ email: user.email, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, input.userId))
      .limit(1)
    if (!viewer || !isCredentialGroupEmailVerified(viewer))
      return { issued: false, reason: 'unavailable' }
    const viewerEmail = normalizeEmail(viewer.email)

    let enrollmentId = input.target.kind === 'self_enrollment' ? null : input.target.enrollmentId
    let created = false
    if (enrollmentId === null) {
      const enrollment = await findOrCreateUnissuedEnrollment(tx, {
        credentialGroupId: input.credentialGroupId,
        email: viewerEmail,
        now,
      })
      enrollmentId = enrollment.row.id
      created = enrollment.created
    } else {
      await lockCredentialGroupEnrollmentLifecycle(tx, enrollmentId)
    }

    const [current] = await tx
      .select({
        email: credentialGroupEnrollment.email,
        userId: credentialGroupEnrollment.userId,
        status: credentialGroupEnrollment.status,
        revokedAt: credentialGroupEnrollment.revokedAt,
        invitationExpiresAt: credentialGroupEnrollment.invitationExpiresAt,
        groupStatus: credentialGroup.status,
      })
      .from(credentialGroupEnrollment)
      .innerJoin(
        credentialGroup,
        eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId)
      )
      .where(
        and(
          eq(credentialGroupEnrollment.id, enrollmentId),
          eq(credentialGroupEnrollment.credentialGroupId, input.credentialGroupId)
        )
      )
      .limit(1)
    if (!current) return { issued: false, reason: 'unavailable' }
    if (isEnrollmentRevoked(current)) return { issued: false, reason: 'revoked' }
    const renewed =
      input.target.kind === 'renew_expired_enrollment' && isEnrollmentRequestExpired(current, now)
    if (!renewed && isEnrollmentRequestExpired(current, now))
      return { issued: false, reason: 'expired' }
    if (current.groupStatus !== 'active') return { issued: false, reason: 'unavailable' }
    if (current.userId ? current.userId !== input.userId : current.email !== viewerEmail)
      return { issued: false, reason: 'unavailable' }

    const bound = !current.userId
    if (bound)
      await tx
        .update(credentialGroupEnrollment)
        .set({
          userId: input.userId,
          ...(renewed ? { invitationExpiresAt: new Date(now.getTime() + INVITATION_TTL_MS) } : {}),
          updatedAt: now,
        })
        .where(eq(credentialGroupEnrollment.id, enrollmentId))
    const { token } = await insertEnrollmentLink(tx, {
      enrollmentId,
      purpose: 'connect',
      optionId: input.optionId,
      now,
    })
    return { issued: true, token, enrollmentId, created, bound, renewed }
  })
}
