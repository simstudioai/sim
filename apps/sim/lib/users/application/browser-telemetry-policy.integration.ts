/**
 * An organization turning browser telemetry off, against real PostgreSQL: the members' settings
 * report it off and locked, and turning it back on is refused. Only the organization's default
 * group decides, because the setting belongs to the account rather than to any workspace.
 */
import { db } from '@sim/db'
import { member, organization, permissionGroup, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: state.userId }, session: { id: 'session-fixture' } }),
}))

import { GET, PATCH } from '@/app/api/users/me/settings/route'

const organizations: string[] = []
const users: string[] = []

async function addUser(organizationId?: string): Promise<string> {
  const id = generateId()
  users.push(id)
  await db.insert(user).values({
    id,
    name: `Person ${id}`,
    email: `${id}@example.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  if (organizationId) {
    await db.insert(member).values({ id: generateId(), organizationId, userId: id, role: 'member' })
  }
  return id
}

async function addGroup(isDefault: boolean, disableBrowserTelemetry: boolean) {
  await db.insert(permissionGroup).values({
    id: generateId(),
    organizationId,
    name: isDefault ? 'Everyone' : `Group ${generateId()}`,
    createdBy: owner,
    isDefault,
    config: { disableBrowserTelemetry },
  })
}

async function readSettings(userId: string) {
  state.userId = userId
  const response = await GET(new NextRequest('http://localhost:3000/api/users/me/settings'), {
    params: Promise.resolve({}),
  })
  const { data } = await response.json()
  return {
    telemetryEnabled: data.telemetryEnabled,
    telemetryManagedByOrganization: data.telemetryManagedByOrganization,
  }
}

async function setTelemetry(userId: string, telemetryEnabled: boolean) {
  state.userId = userId
  const response = await PATCH(
    new NextRequest('http://localhost:3000/api/users/me/settings', {
      method: 'PATCH',
      body: JSON.stringify({ telemetryEnabled }),
      headers: { 'content-type': 'application/json' },
    }),
    { params: Promise.resolve({}) }
  )
  return { status: response.status, body: await response.json() }
}

let organizationId: string
let owner: string
let person: string

beforeEach(async () => {
  organizationId = generateId()
  organizations.push(organizationId)
  await db.insert(organization).values({
    id: organizationId,
    slug: organizationId,
    name: 'Telemetry fixture',
    createdAt: new Date(),
  })
  owner = await addUser(organizationId)
  person = await addUser(organizationId)
})

afterEach(async () => {
  await db.delete(organization).where(inArray(organization.id, organizations.splice(0)))
  await db.delete(user).where(inArray(user.id, users.splice(0)))
})

describe('browser telemetry withheld by the default group', () => {
  beforeEach(() => addGroup(true, true))

  it('reports telemetry off and managed by the organization', async () => {
    expect(await readSettings(person)).toEqual({
      telemetryEnabled: false,
      telemetryManagedByOrganization: true,
    })
  })

  it('refuses turning telemetry on and still lets a member turn it off', async () => {
    expect(await setTelemetry(person, true)).toMatchObject({
      status: 403,
      body: { error: expect.stringContaining('Browser telemetry') },
    })
    expect(await setTelemetry(person, false)).toMatchObject({ status: 200 })
    expect(await readSettings(person)).toMatchObject({ telemetryEnabled: false })
  })
})

describe('browser telemetry not withheld', () => {
  it('ignores the restriction on a group that is not the default', async () => {
    await addGroup(true, false)
    await addGroup(false, true)
    expect(await setTelemetry(person, true)).toMatchObject({ status: 200 })
    expect(await readSettings(person)).toEqual({
      telemetryEnabled: true,
      telemetryManagedByOrganization: false,
    })
  })

  it('leaves a person outside any organization to choose', async () => {
    const outsider = await addUser()
    expect(await setTelemetry(outsider, false)).toMatchObject({ status: 200 })
    expect(await readSettings(outsider)).toEqual({
      telemetryEnabled: false,
      telemetryManagedByOrganization: false,
    })
    expect(await setTelemetry(outsider, true)).toMatchObject({ status: 200 })
    expect(await readSettings(outsider)).toMatchObject({ telemetryEnabled: true })
  })
})
