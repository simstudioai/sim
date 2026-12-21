import { db } from '@sim/db'
import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import {
  member,
  organization,
  organizationApiKey,
  organizationMemberUsageLimit,
  user,
} from '@sim/db/schema'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId, generateShortId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashApiKey } from '@/lib/api-key/crypto'
import {
  GET as getMemberLimit,
  PATCH as setMemberLimit,
} from '@/app/api/v2/organizations/[organizationId]/members/[userId]/usage-limit/route'
import {
  GET as getDefaultLimit,
  PUT as setDefaultLimit,
} from '@/app/api/v2/organizations/[organizationId]/usage-limits/default/route'
import { GET as getBreakdown } from '@/app/api/v2/organizations/[organizationId]/usage/breakdown/route'
import { GET as listEvents } from '@/app/api/v2/organizations/[organizationId]/usage/events/route'
import { GET as getSummary } from '@/app/api/v2/organizations/[organizationId]/usage/summary/route'

/** A self-hosted deployment with usage monitoring on; member caps exist only on hosted ones. */
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isUsageMonitoringEnabled: true,
}))

function newFixture() {
  return {
    orgId: generateId(),
    otherOrgId: generateId(),
    ownerId: generateId(),
    otherOwnerId: generateId(),
    usageKey: `sk-sim-org-${generateShortId(24)}`,
    membersKey: `sk-sim-org-${generateShortId(24)}`,
    limitsKey: `sk-sim-org-${generateShortId(24)}`,
    otherUsageKey: `sk-sim-org-${generateShortId(24)}`,
  }
}

let f = newFixture()

type Handler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>

async function call(
  handler: Handler,
  key: string,
  path: string,
  params: Record<string, string>,
  init: { method?: 'GET' | 'PATCH' | 'PUT'; body?: unknown } = {}
) {
  const headers = new Headers({ 'x-forwarded-for': '127.0.0.1', 'X-API-Key': key })
  if (init.body !== undefined) headers.set('Content-Type', 'application/json')
  const response = await handler(
    new NextRequest(`http://localhost/api/v2/organizations/${path}`, {
      method: init.method ?? 'GET',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    { params: Promise.resolve(params) }
  )
  return { status: response.status, body: await response.json() }
}

const usageReads: Array<[string, Handler, string]> = [
  ['summary', getSummary as Handler, 'usage/summary'],
  ['breakdown', getBreakdown as Handler, 'usage/breakdown?dimension=workspace'],
  ['events', listEvents as Handler, 'usage/events'],
]

async function seed() {
  const now = new Date()
  await db.insert(user).values(
    [f.ownerId, f.otherOwnerId].map((id) => ({
      id,
      name: `Fixture ${id}`,
      email: `${id}@usage-keys.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values(
    [f.orgId, f.otherOrgId].map((id) => ({
      id,
      name: 'Usage keys fixture',
      slug: `usage-keys-${id}`,
      createdAt: now,
    }))
  )
  await db.insert(member).values([
    { id: generateId(), userId: f.ownerId, organizationId: f.orgId, role: 'owner' },
    { id: generateId(), userId: f.otherOwnerId, organizationId: f.otherOrgId, role: 'owner' },
  ])
  const key = (
    organizationId: string,
    name: string,
    value: string,
    scopes: OrganizationApiKeyScope[]
  ) => ({
    id: generateId(),
    organizationId,
    name,
    keyHash: hashApiKey(value),
    displayKey: 'sk-sim-org-...fixt',
    scopes,
  })
  await db
    .insert(organizationApiKey)
    .values([
      key(f.orgId, 'Usage reporting', f.usageKey, ['usage:read']),
      key(f.orgId, 'Directory reader', f.membersKey, ['org-members:read']),
      key(f.orgId, 'Limit setter', f.limitsKey, ['usage-limits:write']),
      key(f.otherOrgId, 'Other reporting', f.otherUsageKey, ['usage:read']),
    ])
}

async function cleanup() {
  const organizationIds = [f.orgId, f.otherOrgId]
  await db
    .delete(organizationMemberUsageLimit)
    .where(inArray(organizationMemberUsageLimit.organizationId, organizationIds))
  await db
    .delete(organizationApiKey)
    .where(inArray(organizationApiKey.organizationId, organizationIds))
  await db.delete(member).where(inArray(member.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(user).where(inArray(user.id, [f.ownerId, f.otherOwnerId]))
}

describe('organization usage reads with an organization API key against PostgreSQL', () => {
  beforeEach(async () => {
    f = newFixture()
    await seed()
  })

  afterEach(cleanup)

  afterAll(async () => {
    await db.$client.end()
  })

  it('reads the organization’s usage summary, breakdown and events with usage:read', async () => {
    for (const [name, handler, path] of usageReads) {
      const response = await call(handler, f.usageKey, `${f.orgId}/${path}`, {
        organizationId: f.orgId,
      })
      expect(response.status, name).toBe(200)
      expect(response.body).toHaveProperty('data')
    }
  })

  it('refuses a key without usage:read, and another organization’s key, as not found', async () => {
    for (const [name, handler, path] of usageReads) {
      for (const key of [f.membersKey, f.otherUsageKey]) {
        const response = await call(handler, key, `${f.orgId}/${path}`, {
          organizationId: f.orgId,
        })
        expect(response.status, name).toBe(404)
      }
    }
  })

  it('reads a member’s usage limit with usage:read but cannot change it', async () => {
    const params = { organizationId: f.orgId, userId: f.ownerId }
    const path = `${f.orgId}/members/${f.ownerId}/usage-limit`

    const read = await call(getMemberLimit as Handler, f.usageKey, path, params)
    const unscoped = await call(getMemberLimit as Handler, f.membersKey, path, params)
    const write = await call(setMemberLimit as Handler, f.usageKey, path, params, {
      method: 'PATCH',
      body: { creditLimit: 100 },
    })

    expect(read).toMatchObject({ status: 200, body: { data: { creditLimit: null } } })
    expect(unscoped.status).toBe(404)
    expect(write.status).toBe(404)
  })

  it('sets the default and member caps only with usage-limits:write', async () => {
    const orgParams = { organizationId: f.orgId }
    const memberParams = { organizationId: f.orgId, userId: f.ownerId }
    const defaultPath = `${f.orgId}/usage-limits/default`
    const memberPath = `${f.orgId}/members/${f.ownerId}/usage-limit`
    const setDefault = (key: string) =>
      call(setDefaultLimit as Handler, key, defaultPath, orgParams, {
        method: 'PUT',
        body: { creditLimit: 400 },
      })

    for (const key of [f.usageKey, f.membersKey, f.otherUsageKey]) {
      expect((await setDefault(key)).status).toBe(404)
    }
    expect(
      (
        await call(setMemberLimit as Handler, f.membersKey, memberPath, memberParams, {
          method: 'PATCH',
          body: { creditLimit: 100 },
        })
      ).status
    ).toBe(404)
    expect(await call(getDefaultLimit as Handler, f.usageKey, defaultPath, orgParams)).toEqual({
      status: 200,
      body: { data: { creditLimit: null } },
    })

    expect(await setDefault(f.limitsKey)).toEqual({
      status: 200,
      body: { data: { creditLimit: 400 } },
    })
    /** The person read is the organization's owner, whom the default never covers. */
    expect(
      await call(getMemberLimit as Handler, f.usageKey, memberPath, memberParams)
    ).toMatchObject({
      status: 200,
      body: {
        data: {
          creditLimit: null,
          limitSource: 'none',
          memberCreditLimit: null,
          defaultCreditLimit: 400,
          isOrganizationOwner: true,
        },
      },
    })

    expect(
      await call(setMemberLimit as Handler, f.limitsKey, memberPath, memberParams, {
        method: 'PATCH',
        body: { creditLimit: 1000 },
      })
    ).toEqual({ status: 200, body: { data: { creditLimit: 1000 } } })
    expect(
      (
        await call(setMemberLimit as Handler, f.limitsKey, memberPath, memberParams, {
          method: 'PATCH',
          body: { creditLimit: 'none' },
        })
      ).status
    ).toBe(400)
    expect(
      await call(getMemberLimit as Handler, f.usageKey, memberPath, memberParams)
    ).toMatchObject({
      status: 200,
      body: {
        data: {
          creditLimit: 1000,
          limitSource: 'member',
          memberCreditLimit: 1000,
          defaultCreditLimit: 400,
        },
      },
    })

    expect(
      await call(setMemberLimit as Handler, f.limitsKey, memberPath, memberParams, {
        method: 'PATCH',
        body: { creditLimit: 'unlimited' },
      })
    ).toEqual({ status: 200, body: { data: { creditLimit: 'unlimited' } } })
    expect(
      await call(getMemberLimit as Handler, f.usageKey, memberPath, memberParams)
    ).toMatchObject({
      status: 200,
      body: {
        data: {
          creditLimit: null,
          limitSource: 'member',
          memberCreditLimit: null,
          defaultCreditLimit: 400,
        },
      },
    })

    expect(
      await call(setMemberLimit as Handler, f.limitsKey, memberPath, memberParams, {
        method: 'PATCH',
        body: { creditLimit: null },
      })
    ).toEqual({ status: 200, body: { data: { creditLimit: null } } })
    expect(
      await call(getMemberLimit as Handler, f.usageKey, memberPath, memberParams)
    ).toMatchObject({
      body: { data: { creditLimit: null, limitSource: 'none', defaultCreditLimit: 400 } },
    })
  })
})
