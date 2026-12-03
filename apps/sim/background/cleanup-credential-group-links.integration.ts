/**
 * Retention of the connect flow's short-lived rows against real PostgreSQL. Failure modes: a
 * request log row the daily cap still reads being deleted; an expired session link a day past
 * expiry being kept; an emailed link, which outlives its expiry once bound, being deleted; a
 * session link the enrollment's legacy invitation column still names being deleted, which would
 * let its token resolve through the column with no expiry; a row exactly at a cutoff being
 * deleted early; a row another run has locked stalling this run; one run draining an unbounded
 * backlog instead of capping its batches.
 */
import { db, dbFor } from '@sim/db'
import {
  credentialGroup,
  credentialGroupConnectionRequest,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  organization,
} from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { runCleanupCredentialGroupLinks } from '@/background/cleanup-credential-group-links'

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
  await Promise.all([db.$client.end(), dbFor('cleanup').$client.end()])
})

describe('runCleanupCredentialGroupLinks', () => {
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

    await runCleanupCredentialGroupLinks(new Date(now))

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

  it('keeps a request exactly at its cutoff and a link not yet expired at its cutoff', async () => {
    const { groupId, enrollmentId } = await createEnrollment(sha256Hex(generateId()))
    const now = Date.now()
    const atRequestCutoff = await insertRequest(groupId, new Date(now - 2 * DAY_MS))
    await insertRequest(groupId, new Date(now - 2 * DAY_MS - 1))
    const pastLinkCutoff = await insertLink(enrollmentId, 'connect', new Date(now - DAY_MS + 1))
    await insertLink(enrollmentId, 'connect', new Date(now - DAY_MS))

    await runCleanupCredentialGroupLinks(new Date(now))

    const requests = await db
      .select({ id: credentialGroupConnectionRequest.id })
      .from(credentialGroupConnectionRequest)
      .where(eq(credentialGroupConnectionRequest.credentialGroupId, groupId))
    expect(requests.map((row) => row.id)).toEqual([atRequestCutoff])
    const links = await db
      .select({ id: credentialGroupEnrollmentLink.id })
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.enrollmentId, enrollmentId))
    expect(links.map((row) => row.id)).toEqual([pastLinkCutoff])
  })

  it('skips a row another run holds instead of waiting for it', async () => {
    const { groupId } = await createEnrollment(sha256Hex(generateId()))
    const old = new Date(Date.now() - 3 * DAY_MS)
    const held = await insertRequest(groupId, old)
    const free = await insertRequest(groupId, old)

    let release = () => {}
    const releaseHeld = new Promise<void>((resolve) => {
      release = resolve
    })
    let markLocked = () => {}
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve
    })
    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM ${credentialGroupConnectionRequest} WHERE id = ${held} FOR UPDATE`
      )
      markLocked()
      await releaseHeld
    })
    await locked
    const outcome = await Promise.race([
      runCleanupCredentialGroupLinks().then(() => 'finished' as const),
      sleep(5_000).then(() => 'blocked' as const),
    ])
    release()
    await holder

    expect(outcome).toBe('finished')
    const remaining = await db
      .select({ id: credentialGroupConnectionRequest.id })
      .from(credentialGroupConnectionRequest)
      .where(inArray(credentialGroupConnectionRequest.id, [held, free]))
    expect(remaining.map((row) => row.id)).toEqual([held])
  })

  it('deletes at most five batches per run, oldest first, leaving the rest for the next run', async () => {
    const { groupId } = await createEnrollment(sha256Hex(generateId()))
    const now = Date.now()
    const rows = Array.from({ length: 5_001 }, (_, index) => ({
      id: generateId(),
      credentialGroupId: groupId,
      email: `backlog-${index}@retention.test`,
      workspaceId: generateId(),
      workflowId: generateId(),
      createdAt: new Date(now - 10 * DAY_MS + index * 1_000),
    }))
    await db.insert(credentialGroupConnectionRequest).values(rows)
    const newest = rows.at(-1)?.id
    const ours = () =>
      db
        .select({ id: credentialGroupConnectionRequest.id })
        .from(credentialGroupConnectionRequest)
        .where(eq(credentialGroupConnectionRequest.credentialGroupId, groupId))

    const first = await runCleanupCredentialGroupLinks(new Date(now))
    expect(first.connectionRequests).toBe(5_000)
    expect((await ours()).map((row) => row.id)).toEqual([newest])

    await runCleanupCredentialGroupLinks(new Date(now))
    expect(await ours()).toEqual([])
  })
})
