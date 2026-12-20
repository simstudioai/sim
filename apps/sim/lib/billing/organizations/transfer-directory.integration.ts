/**
 * Moving a member to another organization ends the source directory's row for them, against real
 * PostgreSQL (SIM-1786), exactly as removing them does: the row is replaced by its tombstone in the
 * same commit, so the source directory no longer lists, governs or relinks them as its member.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  scimConnection,
  scimUser,
  scimUserTombstone,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { transferUserBetweenOrganizations } from '@/lib/billing/organizations/membership'

const sourceOrganizationId = generateId()
const destinationOrganizationId = generateId()
const personId = generateId()
const connectionId = generateId()
const externalId = `directory-${generateId()}`

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: personId,
    name: 'Transferred person',
    email: `${personId}@transfer-directory.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(organization).values(
    [sourceOrganizationId, destinationOrganizationId].map((id) => ({
      id,
      slug: id,
      name: 'Transfer directory fixture',
      createdAt: now,
    }))
  )
  await db.insert(member).values({
    id: generateId(),
    organizationId: sourceOrganizationId,
    userId: personId,
    role: 'member',
  })
  await db.insert(scimConnection).values({
    id: connectionId,
    organizationId: sourceOrganizationId,
    status: 'active',
    settings: {},
  })
  const email = `${personId}@transfer-directory.test`
  await db.insert(scimUser).values({
    id: generateId(),
    connectionId,
    userId: personId,
    externalId,
    userName: email,
    orderKey: personId,
    attributes: {
      userName: email,
      active: true,
      displayName: 'Transferred person',
      name: { formatted: 'Transferred person' },
      emails: [{ value: email, primary: true, type: 'work' }],
    },
  })
})

afterAll(async () => {
  try {
    await db
      .delete(organization)
      .where(inArray(organization.id, [sourceOrganizationId, destinationOrganizationId]))
    await db.delete(user).where(eq(user.id, personId))
  } finally {
    await db.$client.end()
  }
})

describe('transferring a member between organizations', () => {
  it('replaces the source directory row for them with its tombstone', async () => {
    expect(
      await transferUserBetweenOrganizations({
        userId: personId,
        sourceOrganizationId,
        destinationOrganizationId,
        role: 'member',
      })
    ).toMatchObject({ success: true })

    expect(await db.select().from(scimUser).where(eq(scimUser.userId, personId))).toEqual([])
    expect(
      await db
        .select({ externalId: scimUserTombstone.externalId })
        .from(scimUserTombstone)
        .where(eq(scimUserTombstone.userId, personId))
    ).toEqual([{ externalId }])
  })
})
