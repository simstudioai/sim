/** The rules of `address-claim.ts` on every directory write that could break them. */

import { authMock } from '@sim/testing/mocks/auth.mock'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isBillingEnabled: true,
  isEmailVerificationEnabled: true,
  isScimEnabled: true,
}))

import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  account,
  apiKey,
  member,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthTokenFamily,
  organization,
  scimConnection,
  scimUser,
  scimUserTombstone,
  session,
  ssoDomain,
  subscription,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { disconnectOAuthAccounts } from '@/lib/credentials/oauth-accounts'
import { provisionScimUser } from '@/ee/scim/lib/application/users/provision-user'
import { patchScimUser, replaceScimUser } from '@/ee/scim/lib/application/users/update-user'
import { resolveProvisionedIdentity } from '@/ee/scim/lib/identity/resolve-user'
import { insertScimUser } from '@/ee/scim/lib/repository/users'

let organizationId: string
let connectionId: string
let domain: string
let principal: Principal
const userIds: string[] = []

async function seedAccount(options: { verified: boolean }) {
  const id = generateId()
  const email = `${id.toLowerCase()}@${domain}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Ada Lovelace',
    email,
    emailVerified: options.verified,
    createdAt: now,
    updatedAt: now,
  })
  userIds.push(id)
  return { id, email }
}

type Access = 'password' | 'provider' | 'session' | 'personal key' | 'app grant' | 'app token'

/** Gives an account one way for someone to act as it. */
async function grantAccess(userId: string, access: Access) {
  const id = generateId()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + 86_400_000)
  if (access === 'password' || access === 'provider') {
    await db.insert(account).values({
      id,
      accountId: generateId(),
      providerId: access === 'password' ? 'credential' : 'microsoft',
      userId,
      createdAt: now,
      updatedAt: now,
    })
  } else if (access === 'session') {
    await db
      .insert(session)
      .values({ id, token: generateId(), userId, expiresAt, createdAt: now, updatedAt: now })
  } else if (access === 'personal key') {
    await db.insert(apiKey).values({ id, userId, name: 'Personal key', key: generateId() })
  } else {
    await db.insert(oauthClient).values({ id, clientId: id, redirectUris: [], userId })
    await db
      .insert(oauthConsent)
      .values({ id, clientId: id, userId, scopes: ['api:read'], createdAt: now, updatedAt: now })
    const grant = { id, clientId: id, userId, createdAt: now, expiresAt }
    if (access === 'app grant') await db.insert(oauthTokenFamily).values(grant)
    else
      await db
        .insert(oauthAccessToken)
        .values({ ...grant, token: generateId(), scopes: ['api:read'] })
  }
}

function attributes(email: string, active = true) {
  return {
    userName: email,
    active,
    name: { formatted: 'Ada Lovelace' },
    emails: [{ value: email, primary: true }],
  }
}

/** Puts an account in the organization and its directory. */
async function enroll(person: { id: string; email: string }, role = 'member') {
  await db.insert(member).values({ id: generateId(), organizationId, userId: person.id, role })
  const { id } = await insertScimUser(db, {
    connectionId,
    userId: person.id,
    attributes: attributes(person.email),
    active: true,
  })
  return id
}

function changeEmail(scimUserId: string, value: string) {
  return patchScimUser.execute({
    principal,
    input: {
      scimUserId,
      operations: [{ op: 'replace', path: 'emails', value: [{ value, primary: true }] }],
    },
  })
}

async function readAccount(id: string) {
  const [row] = await db
    .select({
      email: user.email,
      normalizedEmail: user.normalizedEmail,
      suspendedAt: user.suspendedAt,
    })
    .from(user)
    .where(eq(user.id, id))
  return row
}

beforeEach(async () => {
  emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
  organizationId = generateId()
  connectionId = generateId()
  domain = `${organizationId.toLowerCase()}.claim.test`
  principal = {
    kind: 'scim_connection',
    organizationId,
    connectionId,
    credentialId: generateId(),
    scopes: ['users:write'],
  }
  const now = new Date()
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Address claims', slug: organizationId })
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'enterprise',
    referenceId: organizationId,
    status: 'active',
    seats: 50,
    metadata: { plan: 'enterprise', referenceId: organizationId, seats: 50 },
    periodStart: now,
    periodEnd: new Date(now.getTime() + 86_400_000),
  })
  await db.insert(ssoDomain).values({
    id: generateId(),
    organizationId,
    domain,
    status: 'verified',
    verificationToken: generateId(),
  })
  await db.insert(scimConnection).values({ id: connectionId, organizationId, status: 'active' })
})

afterEach(async () => {
  await db.delete(subscription).where(eq(subscription.referenceId, organizationId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds.splice(0)))
})

describe('a directory changing the address of an account', () => {
  const claims: [string, { verified?: true; role?: string; access?: Access }][] = [
    ['verified it', { verified: true }],
    ['owns the organization', { role: 'owner' }],
    ['set a password', { access: 'password' }],
    ['linked a provider', { access: 'provider' }],
    ['holds a session', { access: 'session' }],
    ['holds a personal key', { access: 'personal key' }],
    ['authorized an app', { access: 'app grant' }],
    ['authorized an app without a refresh token', { access: 'app token' }],
  ]

  it.each(claims)('leaves it alone when someone %s', async (_claim, { verified, role, access }) => {
    const person = await seedAccount({ verified: verified ?? false })
    if (access) await grantAccess(person.id, access)
    const scimUserId = await enroll(person, role)

    const result = await changeEmail(scimUserId, `other@${domain}`)

    expect((await readAccount(person.id)).email).toBe(person.email)
    expect(result.outcome?.emailChanged).toBe(false)
    expect(result.resource.emails[0].value).toBe(person.email)
    expect((await changeEmail(scimUserId, `other@${domain}`)).outcome).toBeNull()
  })

  it('still deactivates the person when the same request renames them', async () => {
    const person = await seedAccount({ verified: true })
    const scimUserId = await enroll(person)

    await replaceScimUser.execute({
      principal,
      input: { scimUserId, attributes: attributes(`renamed@${domain}`, false) },
    })

    const after = await readAccount(person.id)
    expect(after.email).toBe(person.email)
    expect(after.suspendedAt).not.toBeNull()
  })

  it('moves an address nobody has claimed', async () => {
    const person = await seedAccount({ verified: false })
    const scimUserId = await enroll(person)

    const result = await changeEmail(scimUserId, `corrected@${domain}`)

    expect(result.outcome?.emailChanged).toBe(true)
    expect(await readAccount(person.id)).toMatchObject({
      email: `corrected@${domain}`,
      normalizedEmail: `corrected@${domain}`,
    })
  })

  it('refuses to move one to a domain the organization has not verified', async () => {
    const person = await seedAccount({ verified: false })
    const scimUserId = await enroll(person)

    await expect(changeEmail(scimUserId, 'ada@unverified.test')).rejects.toMatchObject({
      status: 400,
    })
    expect((await readAccount(person.id)).email).toBe(person.email)
  })
})

describe('a directory recreating someone it removed', () => {
  async function resolveRecreated(person: { id: string }, email: string) {
    const externalId = generateId()
    await db
      .insert(scimUserTombstone)
      .values({ id: generateId(), connectionId, externalId, userId: person.id })
    return resolveProvisionedIdentity(db, {
      connectionId,
      organizationId,
      attributes: { ...attributes(email), externalId },
    })
  }

  it('gets their account back only under its own address', async () => {
    const person = await seedAccount({ verified: true })
    expect(await resolveRecreated(person, `other@${domain}`)).toEqual({ action: 'create' })
    expect(await resolveRecreated(person, person.email)).toMatchObject({
      action: 'link',
      userId: person.id,
    })
  })

  it('gets an account nobody used back under a new address', async () => {
    const person = await seedAccount({ verified: false })
    expect(await resolveRecreated(person, `renamed@${domain}`)).toMatchObject({
      action: 'link',
      userId: person.id,
    })
  })
})

describe('a directory linking an account that already exists', () => {
  const link = (email: string) =>
    provisionScimUser.execute({ principal, input: { attributes: attributes(email) } })

  it.each(['provider', 'session', 'personal key', 'app grant', 'app token'] as const)(
    'waits for a proven address while the account holds a %s',
    async (access) => {
      const person = await seedAccount({ verified: false })
      await grantAccess(person.id, access)

      await expect(link(person.email)).rejects.toMatchObject({ status: 409 })
      expect(await db.select().from(member).where(eq(member.userId, person.id))).toHaveLength(0)
      expect(await db.select().from(scimUser).where(eq(scimUser.userId, person.id))).toHaveLength(0)

      await db.update(user).set({ emailVerified: true }).where(eq(user.id, person.id))
      expect((await link(person.email)).userId).toBe(person.id)
    }
  )

  it('waits after the person disconnects the provider they signed in with', async () => {
    const person = await seedAccount({ verified: false })
    await grantAccess(person.id, 'provider')
    await grantAccess(person.id, 'session')
    await disconnectOAuthAccounts({
      userId: person.id,
      provider: 'microsoft',
      providerId: 'microsoft',
    })
    expect(await db.select().from(account).where(eq(account.userId, person.id))).toHaveLength(0)

    await expect(link(person.email)).rejects.toMatchObject({ status: 409 })
  })

  it('links one with only a password, which cannot open a session yet', async () => {
    const person = await seedAccount({ verified: false })
    await grantAccess(person.id, 'password')
    expect((await link(person.email)).userId).toBe(person.id)
  })
})
