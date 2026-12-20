/**
 * Personal secrets withheld by an organization, against real PostgreSQL (SIM-1786). Personal
 * secrets name no workspace, so the organization's default group decides, as it does for the
 * workspace secrets operations: a member it withholds secrets management from can neither read
 * nor save them, and a person outside any organization keeps both.
 */
import { db } from '@sim/db'
import { environment, member, organization, permissionGroup, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({
    user: { id: state.userId, name: 'Secrets fixture', email: `${state.userId}@example.test` },
    session: { id: 'session-fixture' },
  }),
}))

import { GET, POST } from '@/app/api/environment/route'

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

async function readSecrets(userId: string) {
  state.userId = userId
  const response = await GET(new NextRequest('http://localhost:3000/api/environment'), {
    params: Promise.resolve({}),
  })
  return { status: response.status, body: await response.json() }
}

async function saveSecrets(userId: string, variables: Record<string, string>) {
  state.userId = userId
  const response = await POST(
    new NextRequest('http://localhost:3000/api/environment', {
      method: 'POST',
      body: JSON.stringify({ variables }),
      headers: { 'content-type': 'application/json' },
    }),
    { params: Promise.resolve({}) }
  )
  return { status: response.status, body: await response.json() }
}

let organizationId: string
let person: string

beforeEach(async () => {
  organizationId = generateId()
  organizations.push(organizationId)
  await db.insert(organization).values({
    id: organizationId,
    slug: organizationId,
    name: 'Personal secrets fixture',
    createdAt: new Date(),
  })
  const owner = await addUser(organizationId)
  person = await addUser(organizationId)
  await db.insert(permissionGroup).values({
    id: generateId(),
    organizationId,
    name: 'Everyone',
    createdBy: owner,
    isDefault: true,
    config: { hideSecretsTab: true },
  })
})

afterEach(async () => {
  const people = users.splice(0)
  await db.delete(environment).where(inArray(environment.userId, people))
  await db.delete(organization).where(inArray(organization.id, organizations.splice(0)))
  await db.delete(user).where(inArray(user.id, people))
})

describe('personal secrets withheld by the default group', () => {
  it('refuses saving them', async () => {
    expect(await saveSecrets(person, { API_TOKEN: 'secret' })).toMatchObject({
      status: 403,
      body: { details: { code: 'PERMISSION_GROUP_CAPABILITY_BLOCKED' } },
    })
  })

  it('refuses reading them', async () => {
    expect(await readSecrets(person)).toMatchObject({
      status: 403,
      body: { details: { code: 'PERMISSION_GROUP_CAPABILITY_BLOCKED' } },
    })
  })

  it('leaves a person outside any organization to save and read them', async () => {
    const outsider = await addUser()
    expect(await saveSecrets(outsider, { API_TOKEN: 'secret' })).toMatchObject({ status: 200 })
    expect(await readSecrets(outsider)).toMatchObject({
      status: 200,
      body: { data: { API_TOKEN: { key: 'API_TOKEN', value: 'secret' } } },
    })
  })
})
