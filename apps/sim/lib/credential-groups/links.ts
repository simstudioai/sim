import { db } from '@sim/db'
import {
  type CredentialGroupOptionConfig,
  credentialGroup,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import { and, eq, gt, isNotNull, isNull, ne, or, type SQL, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { asOrchestrationError, OrchestrationError } from '@/lib/core/orchestration/types'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import {
  INVITATION_TTL_MS,
  isEnrollmentRevoked,
  isUnissuedInvitationTokenHash,
} from '@/lib/credential-groups/enrollment-lifecycle'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import type { DbTransaction } from '@/lib/db/types'

/**
 * Storage for the bearer links into a Credential Group enrollment: each emailed invitation, member
 * self-enrollment and connect-page hand-off is one `credential_group_enrollment_link` row, so issuing
 * a link never invalidates another. Callers that write hold the enrollment's lifecycle lock.
 *
 * Link lifetimes, decided by {@link unexpiredLinkCondition} alone:
 * - `email`: {@link INVITATION_TTL_MS}. Once a verified user is bound, the newest emailed link (the
 *   one the enrollment's legacy column mirrors) stops expiring: the signed-in user is the authority,
 *   not the email's age. The pre-link app's disconnect rewrites that column, so it also ends that.
 * - `self` and `connect`: {@link SESSION_LINK_TTL_MS}, always. They are minted for the sitting the
 *   person is in.
 *
 * contract-pending(after the enrollment-link expand is fully deployed and no rollback target
 * predates it): the enrollment's legacy `invitation_token_hash` column and its `unissued:` values
 * go in two steps. First make the column nullable and stop writing it; then drop it with its
 * unique index and length check, along with {@link legacyInvitationUnexpiredCondition},
 * {@link adoptLegacyInvitationLink}, and the legacy fallback of
 * {@link findCredentialGroupEnrollmentLinkRecord}. Bound emailed links then need their own marker
 * in place of the column comparison in {@link unexpiredLinkCondition}.
 */

/** How long a `self` or `connect` link lives: it is opened in the sitting it was minted for. */
const SESSION_LINK_TTL_MS = 60 * 60 * 1000

type EnrollmentRow = typeof credentialGroupEnrollment.$inferSelect

type EnrollmentLinkPurpose = (typeof credentialGroupEnrollmentLink.$inferInsert)['purpose']

export function hashInvitationToken(token: string): string {
  return sha256Hex(token)
}

/**
 * Whether a `credential_group_enrollment_link` row is unexpired at `now`, against its enrollment
 * row in the same query. The one expiry rule for links: lookups, the explanation of a dead link,
 * and retention all use it.
 */
export function unexpiredLinkCondition(now: Date): SQL {
  const link = credentialGroupEnrollmentLink
  const enrollment = credentialGroupEnrollment
  return sql`(${or(
    and(
      isNotNull(enrollment.userId),
      eq(link.purpose, 'email'),
      eq(link.tokenHash, enrollment.invitationTokenHash)
    ),
    gt(link.expiresAt, now)
  )})`
}

/** Whether an invitation known only by the enrollment's legacy column is unexpired at `now`. */
function legacyInvitationUnexpiredCondition(now: Date): SQL {
  const enrollment = credentialGroupEnrollment
  return sql`(${or(isNotNull(enrollment.userId), gt(enrollment.invitationExpiresAt, now))})`
}

/**
 * The enrollment a token hash names: its link row's enrollment, else the enrollment whose legacy
 * column holds it. Both lookups are uncorrelated and use a unique index, so a query filtering
 * `credential_group_enrollment.id` by this value reads one row by primary key.
 */
function enrollmentIdForTokenHash(tokenHash: string): SQL {
  const link = credentialGroupEnrollmentLink
  const legacy = alias(credentialGroupEnrollment, 'legacy_invitation')
  const linked = db
    .select({ id: link.enrollmentId })
    .from(link)
    .where(eq(link.tokenHash, tokenHash))
  const legacyInvitation = db
    .select({ id: legacy.id })
    .from(legacy)
    .where(eq(legacy.invitationTokenHash, tokenHash))
  return sql`coalesce((${linked}), (${legacyInvitation}))`
}

/**
 * Matches the enrollment row that `tokenHash` is a live link into: an enrollment nobody revoked,
 * and an unrevoked link that {@link unexpiredLinkCondition} keeps. A hash with no link row falls
 * back to the enrollment's legacy column, an emailed invitation the pre-link app still writes
 * during a deploy or rollback. The pre-link app revokes an enrollment by its status alone, leaving
 * its links unrevoked, so the enrollment's status is checked here too.
 *
 * The enrollment is found by primary key first ({@link enrollmentIdForTokenHash}); the liveness
 * checks then run against that one row.
 */
export function liveEnrollmentLinkCondition(tokenHash: string, now = new Date()): SQL {
  const link = credentialGroupEnrollmentLink
  const enrollment = credentialGroupEnrollment
  return sql`(${and(
    sql`${enrollment.id} = ${enrollmentIdForTokenHash(tokenHash)}`,
    ne(enrollment.status, 'revoked'),
    isNull(enrollment.revokedAt)
  )} and (exists (select 1 from ${link} where ${and(
    eq(link.tokenHash, tokenHash),
    eq(link.enrollmentId, enrollment.id),
    isNull(link.revokedAt),
    unexpiredLinkCondition(now)
  )}) or (${and(
    eq(enrollment.invitationTokenHash, tokenHash),
    legacyInvitationUnexpiredCondition(now)
  )} and not exists (select 1 from ${link} where ${eq(link.tokenHash, tokenHash)}))))`
}

/** Revokes every link into an enrollment; callers hold its lifecycle lock. */
export async function revokeCredentialGroupEnrollmentLinks(
  tx: DbTransaction,
  enrollmentId: string,
  now = new Date()
): Promise<void> {
  await tx
    .update(credentialGroupEnrollmentLink)
    .set({ revokedAt: now })
    .where(
      and(
        eq(credentialGroupEnrollmentLink.enrollmentId, enrollmentId),
        isNull(credentialGroupEnrollmentLink.revokedAt)
      )
    )
}

/**
 * Gives the invitation in an enrollment's legacy column a link row when it has none, so that
 * overwriting the column does not kill a link the released app emailed during a deploy. A revoked
 * enrollment's adopted link is revoked with it.
 */
export async function adoptLegacyInvitationLink(
  tx: DbTransaction,
  current: EnrollmentRow,
  now: Date
): Promise<void> {
  if (isUnissuedInvitationTokenHash(current.invitationTokenHash)) return
  await tx
    .insert(credentialGroupEnrollmentLink)
    .values({
      id: generateId(),
      enrollmentId: current.id,
      tokenHash: current.invitationTokenHash,
      purpose: 'email',
      expiresAt: current.invitationExpiresAt,
      revokedAt: isEnrollmentRevoked(current) ? now : null,
      createdAt: current.invitedAt,
    })
    .onConflictDoNothing({ target: credentialGroupEnrollmentLink.tokenHash })
}

/**
 * Mints a link into an enrollment and returns its bearer token. The caller holds the enrollment's
 * lifecycle lock and has checked the enrollment may receive one.
 */
export async function insertEnrollmentLink(
  tx: DbTransaction,
  input: {
    enrollmentId: string
    purpose: EnrollmentLinkPurpose
    /** Limits the link to one account option; only `connect` links carry one. */
    optionId?: string
    now: Date
    /** Defaults to the purpose's lifetime. */
    expiresAt?: Date
    /** Reuses a token the caller already hashed into the enrollment's legacy column. */
    token?: string
  }
): Promise<{ token: string; linkId: string; expiresAt: Date }> {
  const token = input.token ?? generateId()
  const expiresAt =
    input.expiresAt ??
    new Date(
      input.now.getTime() + (input.purpose === 'email' ? INVITATION_TTL_MS : SESSION_LINK_TTL_MS)
    )
  const [link] = await tx
    .insert(credentialGroupEnrollmentLink)
    .values({
      id: generateId(),
      enrollmentId: input.enrollmentId,
      tokenHash: hashInvitationToken(token),
      purpose: input.purpose,
      optionId: input.optionId ?? null,
      expiresAt,
      createdAt: input.now,
    })
    .returning({ id: credentialGroupEnrollmentLink.id })
  if (!link) throw new Error('Credential group enrollment link insert returned no row')
  return { token, linkId: link.id, expiresAt }
}

/**
 * The single account option a link is limited to, or null when the link (or a legacy token with
 * no link row) may connect any option.
 */
export async function getCredentialGroupEnrollmentLinkOptionId(
  invitationTokenHash: string
): Promise<string | null> {
  const [row] = await db
    .select({ optionId: credentialGroupEnrollmentLink.optionId })
    .from(credentialGroupEnrollmentLink)
    .where(eq(credentialGroupEnrollmentLink.tokenHash, invitationTokenHash))
    .limit(1)
  return row?.optionId ?? null
}

/** A link focused on one account option was used to connect a different one. */
export class CredentialGroupLinkFocusError extends OrchestrationError {
  constructor() {
    super('forbidden', 'This link only connects the account it was sent for')
    this.name = 'CredentialGroupLinkFocusError'
  }
}

/** Whether `error`, or an error it wraps, is a {@link CredentialGroupLinkFocusError}. */
export function isCredentialGroupLinkFocusError(error: unknown): boolean {
  return asOrchestrationError(error) instanceof CredentialGroupLinkFocusError
}

interface CredentialGroupEnrollmentLinkRecord {
  email: string
  userId: string | null
  status: EnrollmentRow['status']
  /** The link's purpose; a legacy column value is an emailed link. */
  purpose: EnrollmentLinkPurpose
  /** Past its expiry under {@link unexpiredLinkCondition}. */
  expired: boolean
  /** The enrollment itself was revoked by an admin. */
  revoked: boolean
  /** This link alone was revoked (a disconnect) while the enrollment may still be live. */
  linkRevoked: boolean
  groupActive: boolean
  organizationName: string
  inviterName: string | null
  /** For a link focused on one option: that option and the group's public ID, to start over. */
  focus: {
    publicId: string
    option: Pick<CredentialGroupOptionConfig, 'id' | 'provider' | 'status'>
  } | null
}

/**
 * Reads the enrollment an invitation token names in any state, so the person holding it can be
 * told why it stopped working. Resolves the token the way {@link liveEnrollmentLinkCondition}
 * does (its link row, else the legacy column when no link row carries the hash) without the
 * liveness filter. Grants no authority: live-link callers authenticate the token instead.
 */
export async function findCredentialGroupEnrollmentLinkRecord(
  token: string
): Promise<CredentialGroupEnrollmentLinkRecord | null> {
  if (!token.trim() || token.length > 128) return null
  const tokenHash = hashInvitationToken(token)
  const link = credentialGroupEnrollmentLink
  const now = new Date()
  const [row] = await db
    .select({
      email: credentialGroupEnrollment.email,
      userId: credentialGroupEnrollment.userId,
      status: credentialGroupEnrollment.status,
      revokedAt: credentialGroupEnrollment.revokedAt,
      expired: sql<boolean>`not (case when ${link.id} is null then ${legacyInvitationUnexpiredCondition(now)} else ${unexpiredLinkCondition(now)} end)`,
      linkPurpose: link.purpose,
      linkOptionId: link.optionId,
      linkRevokedAt: link.revokedAt,
      groupStatus: credentialGroup.status,
      publicId: credentialGroup.publicId,
      options: credentialGroup.options,
      workspaceId: credentialGroup.workspaceId,
      organizationId: credentialGroup.organizationId,
      organizationName: organization.name,
      workspaceName: workspace.name,
      inviterName: user.name,
    })
    .from(credentialGroupEnrollment)
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .leftJoin(
      link,
      and(eq(link.enrollmentId, credentialGroupEnrollment.id), eq(link.tokenHash, tokenHash))
    )
    .leftJoin(workspace, eq(workspace.id, credentialGroup.workspaceId))
    .leftJoin(organization, eq(organization.id, credentialGroup.organizationId))
    .leftJoin(user, eq(user.id, credentialGroupEnrollment.createdBy))
    .where(
      and(
        sql`${credentialGroupEnrollment.id} = ${enrollmentIdForTokenHash(tokenHash)}`,
        or(isNotNull(link.id), eq(credentialGroupEnrollment.invitationTokenHash, tokenHash))
      )
    )
    .limit(1)
  if (!row || !(await isScopedCredentialGroupsAvailable(resourceScopeFromOwner(row)))) return null
  const purpose = row.linkPurpose ?? 'email'
  const focusOption = row.linkOptionId
    ? row.options.find((option) => option.id === row.linkOptionId)
    : undefined
  return {
    email: row.email,
    userId: row.userId,
    status: row.status,
    purpose,
    expired: row.expired,
    revoked: isEnrollmentRevoked(row),
    linkRevoked: row.linkRevokedAt !== null,
    groupActive: row.groupStatus === 'active',
    organizationName: row.organizationName ?? row.workspaceName ?? '',
    inviterName: row.inviterName,
    focus: focusOption
      ? {
          publicId: row.publicId,
          option: {
            id: focusOption.id,
            provider: focusOption.provider,
            status: focusOption.status,
          },
        }
      : null,
  }
}
