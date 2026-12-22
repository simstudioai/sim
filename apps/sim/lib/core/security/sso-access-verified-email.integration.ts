/**
 * Chats and shared files with SSO access admit a visitor by the email on their session. Only a
 * verified email says who the visitor is, so every request either surface answers must check it.
 */

import { db } from '@sim/db'
import {
  account,
  chat,
  member,
  organization,
  publicShare,
  session,
  ssoProvider,
  user,
  workflow,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const requestHeaders = vi.hoisted(() => {
  process.env.EMAIL_VERIFICATION_ENABLED = 'true'
  process.env.SSO_ENABLED = 'true'
  return { current: new Headers() }
})

vi.mock('next/headers', () => ({
  headers: async () => requestHeaders.current,
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

import { chatVerifiedEmailRequiredSchema } from '@/lib/api/contracts/chats'
import { auth } from '@/lib/auth/auth'
import { authorizePublicFileShare, readPublicFileShare } from '@/lib/public-shares/application'
import ChatPage from '@/app/(interfaces)/chat/[identifier]/page'
import { GET as openChat, POST as sendChatMessage } from '@/app/api/chat/[identifier]/route'
import { validateChatAuth } from '@/app/api/chat/utils'
import { GET as downloadFile } from '@/app/api/files/public/[token]/content/route'
import { GET as openEmbeddedImage } from '@/app/api/files/public/[token]/inline/route'
import { GET as openFile } from '@/app/api/files/public/[token]/route'
import PublicFilePage from '@/app/f/[token]/page'

const HOUR_MS = 60 * 60 * 1000
const PASSWORD = 'Verified-email-fixture-password-58!'
const ownerId = generateId()
const visitorId = generateId()
const visitorEmail = `${visitorId}@sso-access.test`
const workspaceId = generateId()
const workflowId = generateId()
const chatId = generateId()
const identifier = `sso-${chatId}`
const fileId = generateId()
const token = generateId()
let visitorSessionId: string

/** Sends the visitor's cookies, as their browser does on the verify page. */
function authRequest(path: string, body: object) {
  return auth.handler(
    new Request(`http://localhost:3000/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        /** The browser's own session, as the verify page sends it. */
        cookie: requestHeaders.current.get('cookie') ?? '',
      },
      body: JSON.stringify(body),
    })
  )
}

function request(path: string, body?: object) {
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: {
      cookie: requestHeaders.current.get('cookie') ?? '',
      'x-forwarded-for': '203.0.113.10',
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
}

async function answer(response: Response) {
  const body = await response.json().catch(() => null)
  return { status: response.status, error: body?.error }
}

const sharePath = `/api/files/public/${token}`
const surfaces: Array<[string, () => Response | Promise<Response>]> = [
  [
    'opening the chat',
    () => openChat(request(`/api/chat/${identifier}`), createRouteContext({ identifier })),
  ],
  [
    'sending the chat a message',
    () =>
      sendChatMessage(
        request(`/api/chat/${identifier}`, { input: 'hello' }),
        createRouteContext({ identifier })
      ),
  ],
  ['opening the file', () => openFile(request(sharePath), createRouteContext({ token }))],
  [
    'downloading the file',
    () => downloadFile(request(`${sharePath}/content`), createRouteContext({ token })),
  ],
  [
    'opening an image embedded in the file',
    () =>
      openEmbeddedImage(
        request(`${sharePath}/inline?fileId=${generateId()}`),
        createRouteContext({ token })
      ),
  ],
]

async function setVisitorVerified(emailVerified: boolean) {
  await db.update(user).set({ emailVerified }).where(eq(user.id, visitorId))
}

async function chatAccess() {
  const [deployment] = await db.select().from(chat).where(eq(chat.id, chatId))
  return validateChatAuth('request-1', deployment, request(`/api/chat/${identifier}`))
}

/** The answer to the code emailed to the visitor, as the verify page submits it. */
async function enterEmailedCode() {
  await authRequest('/email-otp/send-verification-otp', {
    email: visitorEmail,
    type: 'email-verification',
  })
  const [message] = emailMailerMockFns.mockSendEmail.mock.calls.at(-1) ?? []
  const otp = />\s*(\d{6})\s*</.exec(message?.html ?? '')?.[1]
  const response = await authRequest('/email-otp/verify-email', { email: visitorEmail, otp })
  return { status: response.status, code: (await response.json()).code }
}

/** An identity provider on a verified domain, by default the visitor's. */
async function addIdentityProvider(organizationId?: string, domain = 'sso-access.test') {
  await db.insert(ssoProvider).values({
    id: generateId(),
    providerId: `sso-access-${generateId()}`,
    userId: ownerId,
    organizationId,
    issuer: `https://idp.${domain}`,
    domain,
    domainVerified: true,
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [
      { id: ownerId, email: `${ownerId}@sso-access.test` },
      { id: visitorId, email: visitorEmail },
    ].map((row) => ({
      ...row,
      name: 'SSO access fixture',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(account).values({
    id: generateId(),
    accountId: visitorId,
    userId: visitorId,
    providerId: 'credential',
    password: await hashPassword(PASSWORD),
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'SSO access fixture',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'SSO access fixture',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(chat).values({
    id: chatId,
    workflowId,
    userId: ownerId,
    identifier,
    title: 'SSO access fixture',
    authType: 'sso',
    allowedEmails: [visitorEmail],
  })
  await db.insert(workspaceFiles).values({
    id: fileId,
    key: `workspace/${workspaceId}/${fileId}-notes.md`,
    userId: ownerId,
    workspaceId,
    context: 'workspace',
    originalName: 'notes.md',
    contentType: 'text/markdown',
    sizeBytes: 12,
  })
  await db.insert(publicShare).values({
    id: generateId(),
    resourceType: 'file',
    resourceId: fileId,
    workspaceId,
    createdBy: ownerId,
    token,
    authType: 'sso',
    allowedEmails: [visitorEmail],
  })
  emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })

  const signedIn = await authRequest('/sign-in/email', { email: visitorEmail, password: PASSWORD })
  expect(signedIn.status).toBe(200)
  requestHeaders.current = new Headers({
    cookie: signedIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; '),
  })
  const [opened] = await db.select().from(session).where(eq(session.userId, visitorId))
  visitorSessionId = opened.id
}, 90_000)

beforeEach(async () => {
  emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
  await setVisitorVerified(false)
  /** Each test starts with only the visitor's own browser signed in. */
  await db
    .delete(session)
    .where(and(eq(session.userId, visitorId), ne(session.id, visitorSessionId)))
})

afterAll(async () => {
  await db.delete(publicShare).where(eq(publicShare.token, token))
  await db.delete(workspaceFiles).where(eq(workspaceFiles.id, fileId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [ownerId, visitorId]))
})

describe('SSO access for a signed-in visitor on the allow-list', () => {
  it.each(surfaces)('refuses %s while their email is unverified', async (_, open) => {
    expect(await answer(await open())).toEqual({
      status: 401,
      error: 'auth_required_verified_email',
    })
  })

  it.each(surfaces.slice(0, 2))(
    'says which address to verify when refusing %s, in an answer nothing may cache',
    async (_, open) => {
      const response = await open()
      expect(chatVerifiedEmailRequiredSchema.parse(await response.json())).toMatchObject({
        emailVerification: { email: visitorEmail, route: { kind: 'code' } },
      })
      expect(response.headers.get('cache-control')).toBe('private, no-store')
    }
  )

  it('stops reading the file for a visitor whose email stops being verified', async () => {
    await setVisitorVerified(true)
    const access = await authorizePublicFileShare({
      token,
      credential: {
        method: 'GET',
        sessionPrincipal: createSessionPrincipal({ userId: visitorId }),
      },
    })
    if (!access.authorized) throw new Error('Verified visitor was refused')
    await expect(readPublicFileShare({ grant: access.grant })).resolves.toBeDefined()

    await setVisitorVerified(false)
    await expect(readPublicFileShare({ grant: access.grant })).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('sends them from the file page to verify and back to the same file', async () => {
    const page = await PublicFilePage({ params: Promise.resolve({ token }) })
    expect(page.props).toEqual({
      email: visitorEmail,
      route: { kind: 'code' },
      returnTo: `/f/${token}`,
    })
  })

  it('opens the chat and the file in the same session once they enter the emailed code', async () => {
    expect(await enterEmailedCode()).toMatchObject({ status: 200 })

    expect(await chatAccess()).toEqual({ authorized: true, authenticatedEmail: visitorEmail })
    expect((await openFile(request(sharePath), createRouteContext({ token }))).status).toBe(200)
  })

  it('keeps the open session, now verified, when their organization refuses a new one', async () => {
    const organizationId = generateId()
    const now = new Date()
    await db.insert(organization).values({
      id: organizationId,
      name: 'SSO access fixture',
      slug: organizationId,
      requireSso: true,
      createdAt: now,
    })
    await db.insert(member).values({
      id: generateId(),
      organizationId,
      userId: visitorId,
      role: 'member',
      createdAt: now,
    })
    await addIdentityProvider(organizationId)
    const openSessions = () =>
      db
        .select({ id: session.id, expiresAt: session.expiresAt })
        .from(session)
        .where(eq(session.userId, visitorId))
    /** Old enough that an ordinary read would extend it. */
    await db
      .update(session)
      .set({
        expiresAt: new Date(now.getTime() + 10 * 24 * HOUR_MS),
        updatedAt: new Date(now.getTime() - 2 * HOUR_MS),
      })
      .where(eq(session.userId, visitorId))
    try {
      const before = await openSessions()
      expect(await enterEmailedCode()).toEqual({ status: 403, code: 'SSO_REQUIRED' })

      const read = await auth.handler(
        new Request(
          'http://localhost:3000/api/auth/get-session?disableCookieCache=true&disableRefresh=true',
          { headers: requestHeaders.current }
        )
      )
      expect((await read.json()).user).toMatchObject({ email: visitorEmail, emailVerified: true })
      /** The open session stays as it was; only the visitor's other sessions end. */
      const after = await openSessions()
      expect(after).toHaveLength(1)
      expect(before).toContainEqual(after[0])
      expect(await chatAccess()).toMatchObject({ authorized: true })
    } finally {
      await db.delete(organization).where(eq(organization.id, organizationId))
    }
  })

  describe('where no code can be sent', () => {
    beforeEach(async () => {
      emailMailerMockFns.mockHasEmailService.mockReturnValue(false)
      /** An identity provider a finished file left behind would give this deployment a way to verify. */
      await db.delete(ssoProvider)
    })

    it('still refuses them when an identity provider can verify the email', async () => {
      await addIdentityProvider()

      expect(await chatAccess()).toEqual({
        authorized: false,
        error: 'auth_required_verified_email',
        emailVerification: {
          email: visitorEmail,
          route: { kind: 'sign_in', providers: 'SSO' },
        },
      })
    })

    it('still refuses them when their identity provider stores its domain in another spelling', async () => {
      await addIdentityProvider(undefined, '*.SSO-Access.test')

      expect(await chatAccess()).toMatchObject({
        authorized: false,
        emailVerification: { route: { kind: 'sign_in', providers: 'SSO' } },
      })
    })

    it('admits them without an identity when the only identity provider is for another domain', async () => {
      await addIdentityProvider(undefined, 'elsewhere.test')

      expect(await chatAccess()).toEqual({ authorized: true })
    })

    it('still opens the chat page, and refuses them, when identity providers cannot be read', async () => {
      await db.execute(sql`ALTER TABLE sso_provider RENAME TO sso_provider_unreadable`)
      try {
        const page = ChatPage({
          params: Promise.resolve({ identifier }),
          searchParams: Promise.resolve({}),
        })
        await expect(page).resolves.toBeTruthy()
        expect(await chatAccess()).toEqual({
          authorized: false,
          error: 'SSO authentication error',
        })
      } finally {
        await db.execute(sql`ALTER TABLE sso_provider_unreadable RENAME TO sso_provider`)
      }
    })

    it('admits them without an identity when nothing can verify an email', async () => {
      expect(await chatAccess()).toEqual({ authorized: true })
    })
  })
})
