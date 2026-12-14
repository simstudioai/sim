/**
 * Retention of the connect flow's short-lived rows against real PostgreSQL. Failure modes: a
 * request log row the daily cap still reads being deleted; an expired session link a day past
 * expiry being kept; an emailed link, which outlives its expiry once bound, being deleted; a row
 * just inside a cutoff being deleted early, or the two tables treating a row exactly at their
 * cutoff differently; a row another run has locked stalling this run; one run draining an
 * unbounded backlog instead of capping its batches.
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

async function createEnrollment() {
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
    invitationExpiresAt: new Date(Date.now() + 7 * DAY_MS),
    invitedAt: new Date(),
  })
  return { groupId, enrollmentId }
}

async function insertLink(
  enrollmentId: string,
  purpose: 'email' | 'self' | 'connect',
  expiresAt: Date
) {
  const id = generateId()
  await db
    .insert(credentialGroupEnrollmentLink)
    .values({ id, enrollmentId, tokenHash: sha256Hex(generateId()), purpose, expiresAt })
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
    const { groupId, enrollmentId } = await createEnrollment()
    const now = Date.now()
    await insertRequest(groupId, new Date(now - 2 * DAY_MS - HOUR_MS))
    const recentRequest = await insertRequest(groupId, new Date(now - DAY_MS - HOUR_MS))
    await insertLink(enrollmentId, 'self', new Date(now - DAY_MS - HOUR_MS))
    await insertLink(enrollmentId, 'connect', new Date(now - 2 * DAY_MS))
    const recentlyExpired = await insertLink(enrollmentId, 'connect', new Date(now - HOUR_MS))
    const live = await insertLink(enrollmentId, 'connect', new Date(now + HOUR_MS))
    const oldEmail = await insertLink(enrollmentId, 'email', new Date(now - 30 * DAY_MS))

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
    expect(links.map((row) => row.id).sort()).toEqual([recentlyExpired, live, oldEmail].sort())
  })

  it('deletes a request and a link exactly at their cutoffs, keeping ones just inside', async () => {
    const { groupId, enrollmentId } = await createEnrollment()
    const now = Date.now()
    const insideRequestCutoff = await insertRequest(groupId, new Date(now - 2 * DAY_MS + 1))
    await insertRequest(groupId, new Date(now - 2 * DAY_MS))
    const insideLinkCutoff = await insertLink(enrollmentId, 'connect', new Date(now - DAY_MS + 1))
    await insertLink(enrollmentId, 'connect', new Date(now - DAY_MS))

    await runCleanupCredentialGroupLinks(new Date(now))

    const requests = await db
      .select({ id: credentialGroupConnectionRequest.id })
      .from(credentialGroupConnectionRequest)
      .where(eq(credentialGroupConnectionRequest.credentialGroupId, groupId))
    expect(requests.map((row) => row.id)).toEqual([insideRequestCutoff])
    const links = await db
      .select({ id: credentialGroupEnrollmentLink.id })
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.enrollmentId, enrollmentId))
    expect(links.map((row) => row.id)).toEqual([insideLinkCutoff])
  })

  it('skips a row another run holds instead of waiting for it', async () => {
    const { groupId } = await createEnrollment()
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
    const { groupId } = await createEnrollment()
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
