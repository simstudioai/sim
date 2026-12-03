import { db } from '@sim/db'
import {
  type CredentialGroupOptionConfig,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq, inArray, or } from 'drizzle-orm'
import { LIVE_ENROLLMENT_STATUSES } from '@/lib/credential-groups/credentials'
import {
  INVITATION_TTL_MS,
  isEnrollmentRequestExpired,
  isEnrollmentRevoked,
} from '@/lib/credential-groups/enrollment-lifecycle'
import {
  findOrCreateUnissuedEnrollment,
  loadCredentialGroupViewer,
  lockCredentialGroupEnrollmentLifecycle,
} from '@/lib/credential-groups/enrollments'
import { insertEnrollmentLink } from '@/lib/credential-groups/links'
import { isCredentialGroupEmailVerified } from '@/lib/credential-groups/verified-email'
import type { DbTransaction } from '@/lib/db/types'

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
    'id' | 'email' | 'userId' | 'status' | 'invitationExpiresAt'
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
  const viewer = await loadCredentialGroupViewer(input.userId)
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

/**
 * Whether the person's own enrollment already holds a live connection for the option: an active
 * managed account they connected, on an enrollment bound to them that is still live. An account
 * the provider stopped honoring is not live, so the person is offered a reconnect instead.
 */
export async function hasLiveConnectConnection(input: {
  enrollmentId: string
  optionId: string
  userId: string
}): Promise<boolean> {
  const [row] = await db
    .select({ id: credential.id })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .where(
      and(
        eq(credentialGroupEnrollment.id, input.enrollmentId),
        eq(credentialGroupEnrollment.userId, input.userId),
        inArray(credentialGroupEnrollment.status, [...LIVE_ENROLLMENT_STATUSES]),
        eq(credential.credentialGroupOptionId, input.optionId),
        eq(credential.createdBy, input.userId),
        eq(credential.type, 'managed_oauth'),
        eq(credential.managedOauthStatus, 'active')
      )
    )
    .limit(1)
  return row !== undefined
}

/**
 * Re-checks, inside the link's transaction, that the person may still enroll themselves (the
 * member self-enroll checks), holding what it read until the transaction ends.
 */
type MayEnrollThemselves = (tx: DbTransaction) => Promise<boolean>

/** Who the connect link is for and which enrollment it opens. */
export type CredentialGroupConnectLinkTarget =
  /** An enrollment the person already holds: bound to them, or requested at their email. */
  | { kind: 'enrollment'; enrollmentId: string }
  /**
   * An organization member's own request that expired unanswered: as a member may enroll
   * themselves, the link renews it instead of creating another.
   */
  | { kind: 'renew_expired_enrollment'; enrollmentId: string; mayEnroll: MayEnrollThemselves }
  /** An organization member with no enrollment, who asked to connect. */
  | { kind: 'self_enrollment'; mayEnroll: MayEnrollThemselves }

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
  | { issued: false; reason: ConnectLinkRefusalReason }

type ConnectLinkRefusalReason = 'revoked' | 'expired' | 'unavailable'

interface ConnectLinkInput {
  credentialGroupId: string
  userId: string
  optionId: string
  target: CredentialGroupConnectLinkTarget
}

/**
 * A refusal decided inside the link's transaction. Thrown rather than returned so the transaction
 * rolls back: a refusal found after the self-enrollment insert leaves no enrollment behind.
 */
class ConnectLinkRefusal extends Error {
  constructor(readonly reason: ConnectLinkRefusalReason) {
    super(`Connect link refused: ${reason}`)
    this.name = 'ConnectLinkRefusal'
  }
}

/**
 * Mints a short-lived link focused on one account option and, in the same transaction, creates
 * the member's enrollment when they enroll themselves and binds the signed-in person to an
 * unbound one, renewing an expired request a member may answer. The enrollment's lifecycle lock
 * serializes it with revocation, so a revocation that commits first is reported as `revoked` and
 * a later one kills the new link. Inserts a link row only: an existing enrollment's issuer,
 * timestamps and status stay as they are. A refusal writes nothing.
 *
 * The caller has already decided the person may connect; this re-checks, under the lock, only what
 * may have changed since: revocation, expiry, the group still being active, the binding, that the
 * person's verified email still matches an unbound enrollment, and, for a member enrolling
 * themselves or renewing their expired request, that they still pass the member self-enroll checks.
 */
export async function issueCredentialGroupConnectLink(
  input: ConnectLinkInput
): Promise<IssuedCredentialGroupConnectLink> {
  try {
    return await db.transaction(async (tx) => issueConnectLinkInTransaction(tx, input))
  } catch (error) {
    if (error instanceof ConnectLinkRefusal) return { issued: false, reason: error.reason }
    throw error
  }
}

async function issueConnectLinkInTransaction(
  tx: DbTransaction,
  input: ConnectLinkInput
): Promise<Extract<IssuedCredentialGroupConnectLink, { issued: true }>> {
  const now = new Date()
  const [viewer] = await tx
    .select({ email: user.email, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, input.userId))
    .limit(1)
  if (!viewer || !isCredentialGroupEmailVerified(viewer))
    throw new ConnectLinkRefusal('unavailable')
  const viewerEmail = normalizeEmail(viewer.email)

  const { target } = input
  let enrollmentId = target.kind === 'self_enrollment' ? null : target.enrollmentId
  let created = false
  if (enrollmentId === null) {
    if (target.kind === 'self_enrollment' && !(await target.mayEnroll(tx)))
      throw new ConnectLinkRefusal('unavailable')
    const enrollment = await findOrCreateUnissuedEnrollment(tx, {
      credentialGroupId: input.credentialGroupId,
      email: viewerEmail,
      now,
    })
    enrollmentId = enrollment.row.id
    created = enrollment.created
  } else {
    await lockCredentialGroupEnrollmentLifecycle(tx, enrollmentId)
    if (target.kind === 'renew_expired_enrollment' && !(await target.mayEnroll(tx)))
      throw new ConnectLinkRefusal('unavailable')
  }

  const [current] = await tx
    .select({
      email: credentialGroupEnrollment.email,
      userId: credentialGroupEnrollment.userId,
      status: credentialGroupEnrollment.status,
      invitationExpiresAt: credentialGroupEnrollment.invitationExpiresAt,
      groupStatus: credentialGroup.status,
    })
    .from(credentialGroupEnrollment)
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .where(
      and(
        eq(credentialGroupEnrollment.id, enrollmentId),
        eq(credentialGroupEnrollment.credentialGroupId, input.credentialGroupId)
      )
    )
    .limit(1)
  if (!current) throw new ConnectLinkRefusal('unavailable')
  if (isEnrollmentRevoked(current)) throw new ConnectLinkRefusal('revoked')
  const renewed =
    target.kind === 'renew_expired_enrollment' && isEnrollmentRequestExpired(current, now)
  if (!renewed && isEnrollmentRequestExpired(current, now)) throw new ConnectLinkRefusal('expired')
  if (current.groupStatus !== 'active') throw new ConnectLinkRefusal('unavailable')
  if (current.userId ? current.userId !== input.userId : current.email !== viewerEmail)
    throw new ConnectLinkRefusal('unavailable')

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
}
