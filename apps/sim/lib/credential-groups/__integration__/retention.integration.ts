/**
 * Retention of the connect flow's short-lived rows against real PostgreSQL. Failure modes: a
 * request log row the daily cap still reads being deleted; an expired session link a day past
 * expiry being kept; an emailed link, which outlives its expiry once bound, being deleted; a
 * session link the enrollment's legacy invitation column still names being deleted, which would
 * let its token resolve through the column with no expiry.
 */
import { db } from '@sim/db'
import {
  credentialGroup,
  credentialGroupConnectionRequest,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  organization,
} from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { pruneCredentialGroupConnectHistory } from '@/lib/credential-groups/retention'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const organizationIds: string[] = []

async function createEnrollment(legacyTokenHash: string) {
  const organizationId = generateId()
  organizationIds.push(organizationId)
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Retention', slug: organizationId })
  const groupId = generateId()
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: generateId(),
    name: 'Connected accounts',
    options: [],
  })
  const enrollmentId = generateId()
  await db.insert(credentialGroupEnrollment).values({
    id: enrollmentId,
    credentialGroupId: groupId,
    email: `${enrollmentId}@retention.test`,
    status: 'invited',
    invitationTokenHash: legacyTokenHash,
    invitationExpiresAt: new Date(Date.now() + 7 * DAY_MS),
    invitedAt: new Date(),
  })
  return { groupId, enrollmentId }
}

async function insertLink(
  enrollmentId: string,
  purpose: 'email' | 'self' | 'connect',
  expiresAt: Date,
  tokenHash = sha256Hex(generateId())
) {
  const id = generateId()
  await db
    .insert(credentialGroupEnrollmentLink)
    .values({ id, enrollmentId, tokenHash, purpose, expiresAt })
  return id
}

async function insertRequest(groupId: string, createdAt: Date) {
  const id = generateId()
  await db.insert(credentialGroupConnectionRequest).values({
    id,
    credentialGroupId: groupId,
    email: `${id}@retention.test`,
    workspaceId: generateId(),
    workflowId: generateId(),
    createdAt,
  })
  return id
}

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, organizationIds))
})

describe('pruneCredentialGroupConnectHistory', () => {
  it('deletes request log rows past two days and session links a day past expiry, nothing else', async () => {
    const legacyTokenHash = sha256Hex(generateId())
    const { groupId, enrollmentId } = await createEnrollment(legacyTokenHash)
    const now = Date.now()
    await insertRequest(groupId, new Date(now - 2 * DAY_MS - HOUR_MS))
    const recentRequest = await insertRequest(groupId, new Date(now - DAY_MS - HOUR_MS))
    await insertLink(enrollmentId, 'self', new Date(now - DAY_MS - HOUR_MS))
    await insertLink(enrollmentId, 'connect', new Date(now - 2 * DAY_MS))
    const recentlyExpired = await insertLink(enrollmentId, 'connect', new Date(now - HOUR_MS))
    const live = await insertLink(enrollmentId, 'connect', new Date(now + HOUR_MS))
    const oldEmail = await insertLink(enrollmentId, 'email', new Date(now - 30 * DAY_MS))
    const namedByLegacyColumn = await insertLink(
      enrollmentId,
      'self',
      new Date(now - 30 * DAY_MS),
      legacyTokenHash
    )

    await pruneCredentialGroupConnectHistory(new Date(now))

    const requests = await db
      .select({ id: credentialGroupConnectionRequest.id })
      .from(credentialGroupConnectionRequest)
      .where(eq(credentialGroupConnectionRequest.credentialGroupId, groupId))
    expect(requests.map((row) => row.id)).toEqual([recentRequest])
    const links = await db
      .select({ id: credentialGroupEnrollmentLink.id })
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.enrollmentId, enrollmentId))
    expect(links.map((row) => row.id).sort()).toEqual(
      [recentlyExpired, live, oldEmail, namedByLegacyColumn].sort()
    )
  })
})
