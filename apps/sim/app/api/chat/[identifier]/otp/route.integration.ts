import { db } from '@sim/db'
import { chat, user, workflow, workspace } from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createRouteContext } from '@sim/testing/helpers/http'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { redisClient } = vi.hoisted(() => ({
  redisClient: { current: undefined as Redis | undefined },
}))
vi.mock('@/lib/core/config/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/redis')>()),
  getRedisClient: () => redisClient.current,
}))

import {
  MAX_OTP_ATTEMPTS,
  OTP_VERIFY_IP_RATE_LIMIT,
  storeOTP,
  verifyOTP,
} from '@/lib/core/security/otp'
import { PUT } from '@/app/api/chat/[identifier]/otp/route'

const redisUrl = readTestRedisUrl()
const ownerId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const chatId = generateId()
const identifier = `otp-${chatId}`
const email = `${generateId()}@otp.invalid`
const CODE = '246810'
const NEWER_CODE = '135791'
const FAILED = 'Invalid or expired verification code'
const REJECTED = { status: 400, error: FAILED, cookie: null }

async function verify(
  otp: string,
  { address = email, ip }: { address?: string; ip?: string } = {}
) {
  const request = createMockRequest({
    method: 'PUT',
    url: `/api/chat/${identifier}/otp`,
    headers: ip ? { 'x-forwarded-for': ip } : {},
    body: { email: address, otp },
  })
  const response = await PUT(request, createRouteContext({ identifier }))
  const body = (await response.json()) as { error?: string; message?: string }
  return {
    status: response.status,
    error: body.error ?? body.message,
    cookie: response.headers.get('set-cookie'),
  }
}

/** Distinct wrong six-digit guesses that never equal {@link CODE}. */
function wrongGuesses(count: number) {
  return Array.from({ length: count }, (_, index) => String(100000 + index))
}

beforeAll(async () => {
  await db.insert(user).values({
    id: ownerId,
    name: 'OTP fixture',
    email: `${ownerId}@otp.invalid`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'OTP fixture',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'OTP fixture',
    lastSynced: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(chat).values({
    id: chatId,
    workflowId,
    userId: ownerId,
    identifier,
    title: 'OTP fixture',
    authType: 'email',
    allowedEmails: [email],
  })
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, ownerId))
  await redisClient.current?.quit()
})

describe('chat OTP verification', () => {
  describe('real Redis storage', () => {
    beforeAll(async () => {
      redisClient.current = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0 })
      await redisClient.current.connect()
    })
    beforeEach(async () => {
      await redisClient.current?.flushdb()
      await storeOTP('chat', chatId, email, CODE)
    })
    afterEach(async () => {
      vi.restoreAllMocks()
      await db
        .update(chat)
        .set({ authType: 'email', allowedEmails: [email] })
        .where(eq(chat.id, chatId))
    })

    it('rejects without spending the code when the chat no longer uses email auth', async () => {
      await db.update(chat).set({ authType: 'public' }).where(eq(chat.id, chatId))
      for (let attempt = 0; attempt < MAX_OTP_ATTEMPTS; attempt++) {
        expect(await verify(CODE)).toMatchObject({
          status: 400,
          error: 'This chat does not use email authentication',
          cookie: null,
        })
      }
      await db.update(chat).set({ authType: 'email' }).where(eq(chat.id, chatId))
      expect(await verify(CODE)).toMatchObject({ status: 200 })
    })

    it('spends but never accepts a correct code once the email leaves the allow-list', async () => {
      await db
        .update(chat)
        .set({ allowedEmails: ['someone-else@otp.invalid'] })
        .where(eq(chat.id, chatId))
      expect(await verify(CODE)).toMatchObject(REJECTED)
      await db
        .update(chat)
        .set({ allowedEmails: [email] })
        .where(eq(chat.id, chatId))
      expect(await verify(CODE)).toMatchObject(REJECTED)
    })

    it('compares at most the attempt limit of guesses however many clients send them concurrently', async () => {
      const results = await Promise.all(
        wrongGuesses(30).map((guess, index) =>
          verifyOTP('chat', chatId, email, guess, `198.51.100.${index}`)
        )
      )

      expect(results.filter((result) => result === 'invalid')).toHaveLength(MAX_OTP_ATTEMPTS - 1)
      expect(results.filter((result) => result === 'locked')).toHaveLength(1)
      expect(await verify(CODE)).toMatchObject(REJECTED)
    })

    it('answers an allow-listed email exactly like an unlisted one on every failure', async () => {
      const unlisted = `${generateId()}@elsewhere.invalid`
      const unlistedAnswer = await verify('000000', { address: unlisted })

      expect(unlistedAnswer).toEqual(REJECTED)
      for (const [index, guess] of wrongGuesses(MAX_OTP_ATTEMPTS + 1).entries()) {
        expect(await verify(guess, { ip: `192.0.2.${index}` })).toEqual(unlistedAnswer)
      }
    })

    it('lets only one of several concurrent correct submissions succeed', async () => {
      const results = await Promise.all(Array.from({ length: 10 }, () => verify(CODE)))

      const accepted = results.filter((result) => result.status === 200)
      expect(accepted).toHaveLength(1)
      expect(accepted[0].cookie).toContain(`chat_auth_${chatId}=`)
      expect(results.filter((result) => result.cookie !== null)).toHaveLength(1)
    })

    it('keeps a newer code issued while an older correct submission is in flight', async () => {
      const replaceCode = () => storeOTP('chat', chatId, email, NEWER_CODE)
      const client = redisClient.current
      if (!client) throw new Error('Redis client was not connected')
      const evaluate = client.eval.bind(client)
      let calls = 0
      vi.spyOn(client, 'eval').mockImplementation(async (...args) => {
        calls += 1
        if (calls === 2) await replaceCode()
        return evaluate(...args)
      })

      expect(await verify(CODE)).toMatchObject(REJECTED)
      expect(await verify(NEWER_CODE)).toMatchObject({ status: 200 })
    })

    it.each([
      ['one address', () => '203.0.113.1'],
      ['rotating addresses in one IPv6 /64', (index: number) => `2001:db8::${index + 1}`],
      ['no resolvable address', () => undefined],
    ])('never lets a client with %s spend a code others can still use', async (_, ipFor) => {
      for (const [index, guess] of wrongGuesses(MAX_OTP_ATTEMPTS * 2).entries()) {
        expect(await verify(guess, { ip: ipFor(index) })).toEqual(REJECTED)
      }
      expect(await verify(CODE, { ip: ipFor(0) })).toEqual(REJECTED)
      expect(await verify(CODE, { ip: '203.0.113.2' })).toMatchObject({ status: 200 })
    })

    it('gives a client a fresh share of attempts on a newly issued code', async () => {
      for (const guess of wrongGuesses(MAX_OTP_ATTEMPTS)) await verify(guess, { ip: '203.0.113.3' })
      await storeOTP('chat', chatId, email, NEWER_CODE)
      expect(await verify(NEWER_CODE, { ip: '203.0.113.3' })).toMatchObject({ status: 200 })
    })

    it('throttles a flooding client without throttling anyone else', async () => {
      for (let sent = 0; sent < OTP_VERIFY_IP_RATE_LIMIT.maxTokens; sent++) {
        expect(await verify('000000', { ip: '203.0.113.5' })).toEqual(REJECTED)
      }
      expect(await verify('000000', { ip: '203.0.113.5' })).toMatchObject({ status: 429 })
      expect(await verify(CODE, { ip: '203.0.113.6' })).toMatchObject({ status: 200 })
    })

    it('treats a code with no expiry as expired', async () => {
      const key = `otp:${email}:${chatId}`
      await redisClient.current?.set(key, `${CODE}:${MAX_OTP_ATTEMPTS - 1}`)
      expect(await verify(CODE)).toMatchObject(REJECTED)
      expect(await redisClient.current?.exists(key)).toBe(0)
    })

    it('accepts the correct code on the last remaining attempt and mints the auth cookie', async () => {
      for (const [index, guess] of wrongGuesses(MAX_OTP_ATTEMPTS - 1).entries()) {
        expect(await verify(guess, { ip: `192.0.2.${index}` })).toMatchObject(REJECTED)
      }
      const accepted = await verify(CODE)
      expect(accepted.status).toBe(200)
      expect(accepted.cookie).toContain(`chat_auth_${chatId}=`)
      expect(await verify(CODE)).toMatchObject(REJECTED)
    })

    it('keeps the code expiry when a failed attempt is recorded', async () => {
      const key = `otp:${email}:${chatId}`
      await redisClient.current?.pexpire(key, 900)
      expect(await verify('999999')).toMatchObject(REJECTED)
      const ttl = await redisClient.current?.pttl(key)
      expect(ttl).toBeGreaterThan(0)
      expect(ttl).toBeLessThanOrEqual(900)
    })
  })
})
