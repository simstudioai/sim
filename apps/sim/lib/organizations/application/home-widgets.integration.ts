/**
 * The Home widgets' real authorization and persistence boundary: only the acting member's own grant
 * ever reaches a provider, gates hold on the server, a refused token changes stored state, and every
 * read stays bounded. Only the provider's network, and the organization's permission group where a
 * case names one, are replaced.
 */
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  organization,
  organizationSearchIntegration,
  resourcePolicy,
  user,
} from '@sim/db/schema'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { and, eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import * as providerTransport from '@/lib/core/security/input-validation.server'
import { getCredentialGroupProviderAdapter } from '@/lib/credential-groups/provider-registry'
import { encryptManagedOAuthTokenSet } from '@/lib/credentials/managed-oauth'
import * as knowledgeAvailability from '@/lib/knowledge/access/availability'
import {
  listOrganizationHomeCalendars,
  readOrganizationHomeCalendar,
  readOrganizationHomeEmail,
} from '@/lib/organizations/application/home-widgets'
import {
  HOME_CALENDAR_EVENT_LIMIT,
  HOME_EMAIL_THREAD_LIMIT,
  HOME_TEXT_LIMITS,
} from '@/lib/organizations/home/limits'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import { GET as getCalendarRoute } from '@/app/api/organizations/[id]/home/calendar/route'
import { GET as getEmailRoute } from '@/app/api/organizations/[id]/home/email/route'

/** The organization's permission group for the acting member, when a case sets one. */
const permissionGroup = vi.hoisted(() => ({ config: null as PermissionGroupConfig | null }))

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/permission-groups/resolve.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/permission-groups/resolve.server')>()
  return {
    ...actual,
    getUserPermissionConfigForOrganization: async (
      ...args: Parameters<typeof actual.getUserPermissionConfigForOrganization>
    ) => permissionGroup.config ?? actual.getUserPermissionConfigForOrganization(...args),
    getUserPermissionAccessForOrganization: async (
      ...args: Parameters<typeof actual.getUserPermissionAccessForOrganization>
    ) => {
      const access = await actual.getUserPermissionAccessForOrganization(...args)
      return permissionGroup.config ? { ...access, config: permissionGroup.config } : access
    },
  }
})

vi.hoisted(() => {
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: 'home-google-fixture-client',
    GOOGLE_CLIENT_SECRET: 'home-google-fixture-secret',
    MICROSOFT_CLIENT_ID: 'home-microsoft-fixture-client',
    MICROSOFT_CLIENT_SECRET: 'home-microsoft-fixture-secret',
  })
})

const organizationId = generateId()
const otherOrganizationId = generateId()
const memberId = generateId()
const colleagueId = generateId()
const outsiderId = generateId()
const groupId = generateId()
const memberGmail = `member-gmail-${generateId()}`
const memberCalendar = `member-calendar-${generateId()}`
const memberOutlook = `member-outlook-${generateId()}`
const colleagueGmail = `colleague-gmail-${generateId()}`
/** A member with four Gmail accounts, whose merged inbox must match reading every thread. */
const inboxOwnerId = generateId()
const inboxGmails = ['a', 'b', 'c', 'd'].map((name) => `inbox-${name}-${generateId()}`)

const session = (userId: string): SessionPrincipal => ({
  kind: 'session',
  userId,
  sessionId: generateId(),
})
const input = { organizationId }
const day = { organizationId, date: '2026-11-05', timeZone: 'America/Los_Angeles' }

function providerResponse(body: unknown, status = 200) {
  const text = JSON.stringify(body)
  return {
    ok: status < 400,
    status,
    statusText: '',
    headers: new providerTransport.SecureFetchHeaders({}),
    body: null,
    text: async () => text,
    json: async () => body,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
  }
}

const provider = vi.spyOn(providerTransport, 'secureFetchWithValidation')

/** A Gmail, Calendar and Graph stand-in that records the token behind each request. */
function serveProviders(overrides: { status?: number } = {}) {
  const tokens: string[] = []
  provider.mockImplementation(async (url, options) => {
    tokens.push(String(options.headers?.Authorization))
    if (overrides.status) return providerResponse({ error: 'provider text' }, overrides.status)
    if (url.includes('/users/me/profile'))
      return providerResponse({ emailAddress: 'reader@example.com' })
    if (url.includes('gmail.googleapis.com') && url.includes('/threads?'))
      return providerResponse({
        threads: Array.from({ length: 40 }, (_, index) => ({ id: `thread-${index}` })),
      })
    if (url.includes('gmail.googleapis.com'))
      return providerResponse({
        id: 'thread',
        messages: [
          {
            id: 'message',
            snippet: 'Preview',
            payload: {
              headers: [
                { name: 'From', value: 'Ada <ada@example.com>' },
                { name: 'Subject', value: 'Engines' },
                { name: 'Date', value: 'Thu, 5 Nov 2026 10:00:00 +0000' },
              ],
            },
          },
        ],
      })
    if (url.includes('www.googleapis.com/calendar'))
      return providerResponse({
        items: [
          {
            id: 'event',
            status: 'confirmed',
            summary: 'Review',
            htmlLink: 'https://calendar.google.com/event?eid=1',
            start: { dateTime: '2026-11-05T17:00:00Z' },
            end: { dateTime: '2026-11-05T17:30:00Z' },
          },
        ],
      })
    if (url.includes('/me/mailFolders/inbox/messages'))
      return providerResponse({
        value: [
          {
            id: 'outlook-message',
            subject: 'Budget',
            bodyPreview: 'Preview',
            from: { emailAddress: { name: 'Grace', address: 'grace@example.com' } },
            receivedDateTime: '2026-11-05T09:00:00Z',
          },
        ],
      })
    return providerResponse({ value: [] })
  })
  return tokens
}

function setStatus(credentialId: string, managedOauthStatus: 'active' | 'needs_reauth') {
  return db.update(credential).set({ managedOauthStatus }).where(eq(credential.id, credentialId))
}

function setApproval(connectorType: string, approved: boolean) {
  return db
    .update(organizationSearchIntegration)
    .set({ approved })
    .where(
      and(
        eq(organizationSearchIntegration.organizationId, organizationId),
        eq(organizationSearchIntegration.connectorType, connectorType)
      )
    )
}

beforeAll(async () => {
  const policies = {
    gmail: await getCredentialGroupProviderAdapter('gmail').getPolicy(undefined, {}),
    'google-calendar': await getCredentialGroupProviderAdapter('google-calendar').getPolicy(
      undefined,
      {}
    ),
    outlook: await getCredentialGroupProviderAdapter('outlook').getPolicy(undefined, {}),
  }
  const people = [memberId, colleagueId, outsiderId, inboxOwnerId]
  await db.insert(user).values(
    people.map((id) => ({
      id,
      email: `${id}@example.test`,
      name: 'Home fixture',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db.insert(organization).values(
    [organizationId, otherOrganizationId].map((id) => ({
      id,
      name: 'Home fixture',
      slug: id,
      createdAt: new Date(),
    }))
  )
  await db.insert(member).values([
    { id: generateId(), userId: memberId, organizationId, role: 'member' },
    { id: generateId(), userId: colleagueId, organizationId, role: 'member' },
    { id: generateId(), userId: inboxOwnerId, organizationId, role: 'member' },
    {
      id: generateId(),
      userId: outsiderId,
      organizationId: otherOrganizationId,
      role: 'member',
    },
  ])
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: generateId(),
    name: 'Connected accounts',
    options: (['gmail', 'google-calendar', 'outlook'] as const).map((provider) => ({
      id: provider,
      provider,
      label: provider,
      authorizationAppId: policies[provider].authorizationAppId,
      requiredScopes: policies[provider].requiredScopes,
      scopeVersion: policies[provider].scopeVersion,
      required: false,
      status: 'active' as const,
    })),
  })
  await db.insert(resourcePolicy).values({
    id: generateId(),
    organizationId,
    resourceType: 'credential_group',
    resourceId: groupId,
    document: { version: 2, resource: { type: 'credential_group', id: groupId }, statements: [] },
  })
  await db.insert(organizationSearchIntegration).values(
    ['gmail', 'google_calendar'].map((connectorType) => ({
      organizationId,
      connectorType,
      approved: true,
    }))
  )
  const enrollments = new Map(people.map((id) => [id, generateId()]))
  await db.insert(credentialGroupEnrollment).values(
    [memberId, colleagueId, inboxOwnerId].map((userId) => ({
      id: enrollments.get(userId) as string,
      userId,
      credentialGroupId: groupId,
      email: `${userId}@example.test`,
      status: 'completed' as const,
      invitationTokenHash: generateId().replaceAll('-', '').repeat(2),
      invitationExpiresAt: new Date(Date.now() + 60_000),
      invitedAt: new Date(),
    }))
  )
  const grants = [
    { id: memberGmail, userId: memberId, option: 'gmail', providerId: 'google-email' },
    {
      id: memberCalendar,
      userId: memberId,
      option: 'google-calendar',
      providerId: 'google-calendar',
    },
    { id: memberOutlook, userId: memberId, option: 'outlook', providerId: 'outlook' },
    { id: colleagueGmail, userId: colleagueId, option: 'gmail', providerId: 'google-email' },
    ...inboxGmails.map((id) => ({
      id,
      userId: inboxOwnerId,
      option: 'gmail' as const,
      providerId: 'google-email' as const,
    })),
  ] as const
  for (const grant of grants) {
    const policy = policies[grant.option]
    await db.insert(credential).values({
      id: grant.id,
      createdBy: grant.userId,
      credentialGroupEnrollmentId: enrollments.get(grant.userId),
      credentialGroupOptionId: grant.option,
      organizationId,
      type: 'managed_oauth',
      displayName: `${grant.id}@example.test`,
      providerId: grant.providerId,
      managedOauthStatus: 'active',
      managedOauthScopeVersion: policy.scopeVersion,
      grantedScopes: policy.requiredScopes,
      providerSubjectId: grant.id,
      authorizationAppId: policy.authorizationAppId,
      encryptedOauthTokenSet: await encryptManagedOAuthTokenSet({
        accessToken: `token-for-${grant.id}`,
      }),
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      grantedAt: new Date(),
    })
  }
})

beforeEach(async () => {
  await db
    .update(credential)
    .set({ managedOauthStatus: 'active' })
    .where(inArray(credential.id, [memberGmail, memberCalendar, memberOutlook, colleagueGmail]))
  await db
    .update(organizationSearchIntegration)
    .set({ approved: true })
    .where(eq(organizationSearchIntegration.organizationId, organizationId))
})

afterEach(() => {
  provider.mockReset()
  permissionGroup.config = null
})

afterAll(async () => {
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
  await db.delete(user).where(inArray(user.id, [memberId, colleagueId, outsiderId, inboxOwnerId]))
  provider.mockRestore()
})

describe('whose mail a widget reads', () => {
  it('sends only the acting member’s token and lists only their accounts', async () => {
    const tokens = serveProviders()
    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    expect(email.accounts.map((account) => account.credentialId).sort()).toEqual(
      [memberGmail, memberOutlook].sort()
    )
    expect(new Set(tokens)).toEqual(
      new Set([`Bearer token-for-${memberGmail}`, `Bearer token-for-${memberOutlook}`])
    )
  })

  it('gives a colleague their own account, not the first member’s', async () => {
    const tokens = serveProviders()
    const email = await readOrganizationHomeEmail.execute({
      principal: session(colleagueId),
      input,
    })
    expect(email.accounts.map((account) => account.credentialId)).toEqual([colleagueGmail])
    expect(new Set(tokens)).toEqual(new Set([`Bearer token-for-${colleagueGmail}`]))
  })

  it('never lets a calendar pick reach another member’s account', async () => {
    const tokens = serveProviders()
    const calendar = await readOrganizationHomeCalendar.execute({
      principal: session(memberId),
      input: {
        ...day,
        calendars: {
          [colleagueGmail]: 'colleague-calendar',
          [memberCalendar]: 'team@group.calendar.google.com',
        },
      },
    })
    expect(calendar.accounts.map((account) => account.credentialId).sort()).toEqual(
      [memberCalendar, memberOutlook].sort()
    )
    expect(tokens).not.toContain(`Bearer token-for-${colleagueGmail}`)
    const urls = provider.mock.calls.map(([url]) => decodeURIComponent(url))
    expect(urls.some((url) => url.includes('/calendars/team@group.calendar.google.com/'))).toBe(
      true
    )
    expect(urls.some((url) => url.includes('colleague-calendar'))).toBe(false)
  })

  it('reads the primary calendar when a pick is no longer shared, without asking to reconnect', async () => {
    serveProviders()
    const served = provider.getMockImplementation()
    if (!served) throw new Error('The provider stand-in is not installed')
    provider.mockImplementation(async (url, options) =>
      decodeURIComponent(url).includes('/calendars/revoked@group.calendar.google.com/')
        ? providerResponse({ error: 'provider text' }, 403)
        : served(url, options)
    )
    const calendar = await readOrganizationHomeCalendar.execute({
      principal: session(memberId),
      input: { ...day, calendars: { [memberCalendar]: 'revoked@group.calendar.google.com' } },
    })
    expect(calendar.accounts.find((a) => a.credentialId === memberCalendar)?.state).toBe('ready')
    const urls = provider.mock.calls.map(([url]) => decodeURIComponent(url))
    expect(urls.some((url) => url.includes('/calendars/primary/'))).toBe(true)
  })

  it('lists only the acting member’s calendars for Change calendar', async () => {
    const tokens = serveProviders()
    await listOrganizationHomeCalendars.execute({ principal: session(colleagueId), input })
    expect(tokens).toEqual([])
    await listOrganizationHomeCalendars.execute({ principal: session(memberId), input })
    expect(new Set(tokens)).toEqual(
      new Set([`Bearer token-for-${memberCalendar}`, `Bearer token-for-${memberOutlook}`])
    )
  })

  it('refuses someone outside the organization before any provider is asked', async () => {
    serveProviders()
    await expect(
      readOrganizationHomeEmail.execute({ principal: session(outsiderId), input })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(provider).not.toHaveBeenCalled()
  })

  it('refuses a principal that is not a session, so no key or delegated run can read mail', async () => {
    serveProviders()
    await expect(
      readOrganizationHomeEmail.execute({
        principal: {
          kind: 'personal_api_key',
          userId: memberId,
          keyId: generateId(),
          access: 'write',
        },
        input,
      })
    ).rejects.toBeInstanceOf(PrincipalKindAuthorizationError)
    expect(provider).not.toHaveBeenCalled()
  })
})

describe('what a widget reports', () => {
  it('refuses a member with no integrations surface, before any provider', async () => {
    serveProviders()
    /** For the whole read: the accounts use case around the widget asks too. */
    const memberScoped = vi
      .spyOn(knowledgeAvailability, 'isKnowledgeMemberAccessAvailable')
      .mockResolvedValue(false)
    try {
      await expect(
        readOrganizationHomeEmail.execute({ principal: session(memberId), input })
      ).rejects.toMatchObject({ code: 'forbidden' })
      expect(provider).not.toHaveBeenCalled()
    } finally {
      memberScoped.mockRestore()
    }
  })

  it('settles both reads on reconnect when they race a token the provider refuses', async () => {
    provider.mockImplementation(async () => providerResponse({ error: 'provider text' }, 401))
    const [email, calendar] = await Promise.all([
      readOrganizationHomeEmail.execute({ principal: session(memberId), input }),
      readOrganizationHomeCalendar.execute({ principal: session(memberId), input: day }),
    ])
    const outlook = (accounts: { credentialId: string; state: string }[]) =>
      accounts.find((account) => account.credentialId === memberOutlook)?.state
    expect(outlook(email.accounts)).toBe('needs_reauth')
    expect(outlook(calendar.accounts)).toBe('needs_reauth')
  })

  it('reports a connection awaiting reconnection without asking its provider', async () => {
    const tokens = serveProviders()
    await setStatus(memberGmail, 'needs_reauth')
    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    expect(email.accounts.find((a) => a.credentialId === memberGmail)?.state).toBe('needs_reauth')
    expect(tokens).not.toContain(`Bearer token-for-${memberGmail}`)
  })

  it('records a token the provider refuses, so the next read asks to reconnect', async () => {
    serveProviders({ status: 401 })
    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    expect(email.accounts.find((a) => a.credentialId === memberGmail)?.state).toBe('needs_reauth')
    const [stored] = await db
      .select({ status: credential.managedOauthStatus })
      .from(credential)
      .where(eq(credential.id, memberGmail))
    expect(stored.status).toBe('needs_reauth')
  })

  it.each([429, 500, 503])(
    'reports a provider %i as retryable and leaves the connection alone',
    async (status) => {
      serveProviders({ status })
      const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
      expect(email.accounts.map((account) => account.state)).toEqual(['unavailable', 'unavailable'])
      expect(email.threads).toEqual([])
      const [stored] = await db
        .select({ status: credential.managedOauthStatus })
        .from(credential)
        .where(eq(credential.id, memberGmail))
      expect(stored.status).toBe('active')
    }
  )

  it('stops reading a provider the organization withdrew, without asking it', async () => {
    const tokens = serveProviders()
    await setApproval('gmail', false)
    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    expect(email.accounts.find((a) => a.credentialId === memberGmail)?.state).toBe('not_offered')
    expect(tokens).not.toContain(`Bearer token-for-${memberGmail}`)
  })

  it('stops reading a provider the member’s permission group withholds, without asking it', async () => {
    const tokens = serveProviders()
    permissionGroup.config = {
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      allowedIntegrations: ['outlook'],
    }
    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    expect(email.accounts.find((a) => a.credentialId === memberGmail)?.state).toBe('not_offered')
    expect(email.accounts.find((a) => a.credentialId === memberOutlook)?.state).toBe('ready')
    expect(tokens).not.toContain(`Bearer token-for-${memberGmail}`)
  })

  it('stops reading mail whose read tool the permission group denies, though other tools of its provider stay allowed', async () => {
    const tokens = serveProviders()
    permissionGroup.config = {
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      deniedTools: ['gmail_get_thread_v2'],
    }
    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    expect(email.accounts.find((a) => a.credentialId === memberGmail)?.state).toBe('not_offered')
    expect(email.accounts.find((a) => a.credentialId === memberOutlook)?.state).toBe('ready')
    expect(tokens).not.toContain(`Bearer token-for-${memberGmail}`)
  })

  it('stops reading a calendar whose read tool the permission group denies, leaving that account’s mail', async () => {
    const tokens = serveProviders()
    permissionGroup.config = {
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      deniedTools: ['outlook_calendar_list_events'],
    }
    const calendar = await readOrganizationHomeCalendar.execute({
      principal: session(memberId),
      input: day,
    })
    expect(calendar.accounts.find((a) => a.credentialId === memberOutlook)?.state).toBe(
      'not_offered'
    )
    expect(calendar.accounts.find((a) => a.credentialId === memberCalendar)?.state).toBe('ready')
    expect(tokens).not.toContain(`Bearer token-for-${memberOutlook}`)
    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    expect(email.accounts.find((a) => a.credentialId === memberOutlook)?.state).toBe('ready')
  })

  it('refuses a member whose permission group withholds Search, before any provider', async () => {
    serveProviders()
    permissionGroup.config = { ...DEFAULT_PERMISSION_GROUP_CONFIG, hideKnowledgeBaseTab: true }
    await expect(
      readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(provider).not.toHaveBeenCalled()
  })

  it('bounds the list merged across accounts', async () => {
    serveProviders()
    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    expect(email.threads).toHaveLength(HOME_EMAIL_THREAD_LIMIT)
  })

  it('sends every provider request with a byte cap and no redirects', async () => {
    serveProviders()
    await readOrganizationHomeEmail.execute({ principal: session(memberId), input })
    await readOrganizationHomeCalendar.execute({ principal: session(memberId), input: day })
    expect(provider).toHaveBeenCalled()
    for (const [, options] of provider.mock.calls) {
      expect(options.maxRedirects).toBe(0)
      expect(options.maxResponseBytes).toBeGreaterThan(0)
      expect(options.maxResponseBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
    }
  })

  it('bounds an oversized provider answer: rows and text', async () => {
    const long = 'x'.repeat(600)
    provider.mockImplementation(async (url) => {
      if (url.includes('www.googleapis.com/calendar'))
        return providerResponse({
          items: Array.from({ length: 60 }, (_, index) => ({
            id: `event-${index}`,
            status: 'confirmed',
            summary: long,
            start: { dateTime: '2026-11-05T17:00:00Z' },
            end: { dateTime: '2026-11-05T17:30:00Z' },
          })),
        })
      return providerResponse({ value: [] })
    })
    const calendar = await readOrganizationHomeCalendar.execute({
      principal: session(memberId),
      input: day,
    })
    expect(calendar.events.length).toBeGreaterThan(0)
    expect(calendar.events.length).toBeLessThanOrEqual(HOME_CALENDAR_EVENT_LIMIT)
    for (const event of calendar.events) {
      expect(event.title.length).toBeLessThanOrEqual(HOME_TEXT_LIMITS.title)
    }
  })

  it('reads the requested day in the requested zone', async () => {
    serveProviders()
    const calendar = await readOrganizationHomeCalendar.execute({
      principal: session(memberId),
      input: day,
    })
    expect(calendar.window).toEqual({
      startAt: '2026-11-05T08:00:00.000Z',
      endAt: '2026-11-06T08:00:00.000Z',
    })
    const urls = provider.mock.calls.map(([url]) => new URL(url))
    const google = urls.find((url) => url.hostname === 'www.googleapis.com')
    const graph = urls.find((url) => url.searchParams.has('startDateTime'))
    expect(google?.searchParams.get('timeMin')).toBe(calendar.window.startAt)
    expect(graph?.searchParams.get('startDateTime')).toBe(calendar.window.startAt)
    expect(calendar.accounts.map((a) => a.credentialId).sort()).toEqual(
      [memberCalendar, memberOutlook].sort()
    )
  })
})

describe('merging several mailboxes', () => {
  const minute = (value: number) => new Date(Date.UTC(2026, 10, 5, 0, value)).toISOString()
  const descending = (from: number, count: number, step = 1) =>
    Array.from({ length: count }, (_, index) => from - index * step)

  /**
   * Each account's inbox, newest first, as minutes past midnight; a thread's id carries its minute
   * so its read can answer with that date. Returns how many threads were read one by one.
   */
  function serveMailboxes(minutesByAccount: number[][]) {
    const reads = { threads: 0 }
    provider.mockImplementation(async (url, options) => {
      const token = String(options.headers?.Authorization).replace('Bearer token-for-', '')
      const account = inboxGmails.indexOf(token)
      if (url.includes('/users/me/profile'))
        return providerResponse({ emailAddress: 'reader@example.com' })
      if (url.includes('/threads?'))
        return providerResponse({
          threads: (minutesByAccount[account] ?? []).map((value) => ({
            id: `${account}-${value}`,
          })),
        })
      const id = /\/threads\/([^?]+)/.exec(url)?.[1] ?? ''
      reads.threads += 1
      return providerResponse({
        id,
        messages: [
          {
            id: `message-${id}`,
            snippet: 'Preview',
            payload: {
              headers: [
                { name: 'From', value: 'Ada <ada@example.com>' },
                { name: 'Subject', value: id },
                { name: 'Date', value: new Date(minute(Number(id.split('-')[1]))).toUTCString() },
              ],
            },
          },
        ],
      })
    })
    return reads
  }

  it.each([
    [
      'one mailbox holding every recent thread',
      [descending(900, 15), descending(100, 15), descending(50, 15), descending(20, 15)],
      31,
    ],
    ['mailboxes too quiet to fill their share', [descending(900, 15), [800], [], [700, 600]], 18],
    [
      'an even spread',
      [
        descending(900, 15, 4),
        descending(899, 15, 4),
        descending(898, 15, 4),
        descending(897, 15, 4),
      ],
      19,
    ],
  ])('shows what reading every thread would, on %s', async (_label, mailboxes, maxReads) => {
    const reads = serveMailboxes(mailboxes)

    const email = await readOrganizationHomeEmail.execute({
      principal: session(inboxOwnerId),
      input,
    })

    const everyThread = mailboxes
      .flat()
      .map(minute)
      .sort((left, right) => compareStrings(right, left))
      .slice(0, HOME_EMAIL_THREAD_LIMIT)
    expect(email.threads.map((thread) => thread.receivedAt)).toEqual(everyThread)
    expect(reads.threads).toBeLessThanOrEqual(maxReads)
  })

  it('fills the list from an Outlook inbox newer than every Gmail thread, past ten messages', async () => {
    const outlook = descending(900, 25)
    const graphUrls: URL[] = []
    provider.mockImplementation(async (url) => {
      if (url.includes('/me/mailFolders/inbox/messages')) {
        const page = new URL(url)
        graphUrls.push(page)
        const top = Number(page.searchParams.get('$top'))
        const skip = Number(page.searchParams.get('$skip') ?? 0)
        const next = new URL(page)
        next.searchParams.set('$skip', String(skip + top))
        return providerResponse({
          value: outlook.slice(skip, skip + top).map((value) => ({
            id: `outlook-${value}`,
            subject: 'Budget',
            from: { emailAddress: { name: 'Grace', address: 'grace@example.com' } },
            receivedDateTime: minute(value),
          })),
          ...(skip + top < outlook.length ? { '@odata.nextLink': next.toString() } : {}),
        })
      }
      if (url.includes('/users/me/profile'))
        return providerResponse({ emailAddress: 'reader@example.com' })
      if (url.includes('/threads?'))
        return providerResponse({
          threads: descending(100, 15).map((value) => ({ id: `gmail-${value}` })),
        })
      const id = /\/threads\/([^?]+)/.exec(url)?.[1] ?? ''
      return providerResponse({
        id,
        messages: [
          {
            id: `message-${id}`,
            payload: {
              headers: [
                { name: 'From', value: 'Ada <ada@example.com>' },
                { name: 'Subject', value: id },
                { name: 'Date', value: new Date(minute(Number(id.split('-')[1]))).toUTCString() },
              ],
            },
          },
        ],
      })
    })

    const email = await readOrganizationHomeEmail.execute({ principal: session(memberId), input })

    expect(email.threads.map((thread) => thread.receivedAt)).toEqual(
      outlook.slice(0, HOME_EMAIL_THREAD_LIMIT).map(minute)
    )
    for (const url of graphUrls) expect(url.searchParams.getAll('$select')).toHaveLength(1)
  })
})

describe('the routes', () => {
  const emailRequest = () =>
    getEmailRoute(
      new NextRequest(`http://localhost:3000/api/organizations/${organizationId}/home/email`),
      { params: Promise.resolve({ id: organizationId }) }
    )
  const calendarRequest = (query: string) =>
    getCalendarRoute(
      new NextRequest(
        `http://localhost:3000/api/organizations/${organizationId}/home/calendar?${query}`
      ),
      { params: Promise.resolve({ id: organizationId }) }
    )
  const signInAs = (userId: string) =>
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: userId },
      session: { id: generateId() },
    })

  it('answers no session with 401 and never reaches a provider', async () => {
    serveProviders()
    authMockFns.mockGetSession.mockResolvedValue(null)
    expect((await emailRequest()).status).toBe(401)
    expect(provider).not.toHaveBeenCalled()
  })

  it('answers a non-member with 404, concealing the organization', async () => {
    serveProviders()
    signInAs(outsiderId)
    expect((await emailRequest()).status).toBe(404)
    expect(provider).not.toHaveBeenCalled()
  })

  it('answers a member with their mail, marked uncacheable', async () => {
    serveProviders()
    signInAs(memberId)
    const response = await emailRequest()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
  })

  it('rejects a malformed day or zone', async () => {
    serveProviders()
    signInAs(memberId)
    expect((await calendarRequest('date=tomorrow&timeZone=UTC')).status).toBe(400)
    expect((await calendarRequest('date=2026-11-05&timeZone=Mars/Olympus')).status).toBe(400)
    expect(provider).not.toHaveBeenCalled()
  })
})
