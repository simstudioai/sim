/**
 * The 0490 link backfill against real Postgres: invitations written before links existed (only the
 * enrollment's `invitation_token_hash` column, no link row) each become exactly one emailed link
 * carrying the enrollment's expiry and revocation, an enrollment without a hash gets none, a replay
 * of the statement adds nothing, and every token then answers as its invitation did. The backfill
 * statement is read from the migration file itself.
 */
import { readFile } from 'node:fs/promises'
import { db } from '@sim/db'
import {
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  member,
  organization,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { authenticatePublicCredentialGroupEnrollment } from '@/lib/credential-groups/enrollments'
import {
  findCredentialGroupEnrollmentLinkRecord,
  hashInvitationToken,
} from '@/lib/credential-groups/links'
import { ensureWorkspaceAccountsGroup } from '@/lib/credential-groups/service'

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

const MIGRATION_URL = new URL(
  '../../../../../packages/db/migrations/0490_credential_group_connect.sql',
  import.meta.url
)
const DAY_MS = 24 * 60 * 60 * 1000

const organizationId = generateId()
const adminId = generateId()
const boundUserId = generateId()
let groupId = ''

interface SeededInvitation {
  label: string
  enrollmentId: string
  token: string
  revokedByStatus: boolean
  expiresAt: Date
}

const invitations: SeededInvitation[] = []
const hashlessEnrollmentId = generateId()

/** Writes an enrollment as it was before links existed: its invitation only in the column. */
async function seedColumnInvitation(input: {
  label: string
  expiresInMs: number
  status?: 'invited' | 'revoked' | 'completed'
  userId?: string
}): Promise<void> {
  const enrollmentId = generateId()
  const token = generateId()
  const now = Date.now()
  const expiresAt = new Date(now + input.expiresInMs)
  await db.insert(credentialGroupEnrollment).values({
    id: enrollmentId,
    credentialGroupId: groupId,
    email: `${enrollmentId}@backfill.test`.toLowerCase(),
    userId: input.userId ?? null,
    status: input.status ?? 'invited',
    invitationTokenHash: hashInvitationToken(token),
    invitationExpiresAt: expiresAt,
    invitedAt: new Date(now - DAY_MS),
    createdBy: adminId,
  })
  invitations.push({
    label: input.label,
    enrollmentId,
    token,
    revokedByStatus: input.status === 'revoked',
    expiresAt,
  })
}

async function backfillStatement(): Promise<string> {
  const migration = await readFile(MIGRATION_URL, 'utf8')
  const statements = migration
    .split('--> statement-breakpoint')
    .filter((statement) => statement.includes('INSERT INTO "credential_group_enrollment_link"'))
  if (statements.length !== 1 || !statements[0])
    throw new Error('0490 no longer has exactly one link backfill statement')
  return statements[0]
}

async function answers(token: string) {
  const [identity, record] = await Promise.all([
    authenticatePublicCredentialGroupEnrollment(token),
    findCredentialGroupEnrollmentLinkRecord(token),
  ])
  return {
    live: identity !== null,
    expired: record?.expired,
    revoked: record?.revoked,
    linkRevoked: record?.linkRevoked,
  }
}

beforeAll(async () => {
  await db.insert(user).values(
    [adminId, boundUserId].map((id) => ({
      id,
      name: 'Backfill fixture',
      email: `${id}@backfill.test`.toLowerCase(),
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Backfill', slug: organizationId })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: adminId, role: 'owner' })
  groupId = (await ensureWorkspaceAccountsGroup({ kind: 'organization', organizationId }, adminId))
    .id

  await seedColumnInvitation({ label: 'live and unbound', expiresInMs: 3 * DAY_MS })
  await seedColumnInvitation({
    label: 'revoked by status alone',
    expiresInMs: 3 * DAY_MS,
    status: 'revoked',
  })
  await seedColumnInvitation({ label: 'expired and unbound', expiresInMs: -DAY_MS })
  await seedColumnInvitation({
    label: 'expired but bound to its person',
    expiresInMs: -DAY_MS,
    status: 'completed',
    userId: boundUserId,
  })
  await db.insert(credentialGroupEnrollment).values({
    id: hashlessEnrollmentId,
    credentialGroupId: groupId,
    email: `${hashlessEnrollmentId}@backfill.test`.toLowerCase(),
    invitationExpiresAt: new Date(Date.now() + DAY_MS),
    invitedAt: new Date(),
  })
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [adminId, boundUserId]))
})

describe('0490 enrollment link backfill', () => {
  it('turns each invitation into one emailed link that answers as the invitation did, even when replayed', async () => {
    const statement = await backfillStatement()
    await db.execute(sql.raw(statement))
    await db.execute(sql.raw(statement))

    const links = await db
      .select()
      .from(credentialGroupEnrollmentLink)
      .where(
        inArray(credentialGroupEnrollmentLink.enrollmentId, [
          ...invitations.map((invitation) => invitation.enrollmentId),
          hashlessEnrollmentId,
        ])
      )
    for (const invitation of invitations) {
      const own = links.filter((link) => link.enrollmentId === invitation.enrollmentId)
      expect(own, invitation.label).toHaveLength(1)
      expect(own[0], invitation.label).toMatchObject({
        tokenHash: hashInvitationToken(invitation.token),
        purpose: 'email',
        optionId: null,
        expiresAt: invitation.expiresAt,
      })
      expect(own[0]?.revokedAt !== null, invitation.label).toBe(invitation.revokedByStatus)
    }

    expect(links.some((link) => link.enrollmentId === hashlessEnrollmentId)).toBe(false)

    const after = await Promise.all(invitations.map((invitation) => answers(invitation.token)))
    expect(after).toEqual([
      { live: true, expired: false, revoked: false, linkRevoked: false },
      { live: false, expired: false, revoked: true, linkRevoked: true },
      { live: false, expired: true, revoked: false, linkRevoked: false },
      { live: true, expired: false, revoked: false, linkRevoked: false },
    ])
  })
})
