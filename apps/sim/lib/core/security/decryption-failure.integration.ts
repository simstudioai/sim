/**
 * What a client and the server logs see when a stored secret does not decrypt (SIM-1613), against
 * real PostgreSQL and the production route boundary. Every cause, in both the general secret codec
 * (`decryptSecret`) and sealed account tokens (`sealedText` columns), reaches the client as the same
 * generic 500 with a request id, and the log names only the failure reason: never the stored value,
 * the plaintext, the key or the underlying crypto error.
 *
 * Set `DECRYPTION_FAILURE_REPORT_PATH` to write each case's response and log lines as a JSON report.
 */
import { writeFileSync } from 'node:fs'
import { db } from '@sim/db'
import { account, user } from '@sim/db/schema'
import { encrypt, type SecretDecryptionFailure, seal } from '@sim/security/encryption'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { getAllMockLoggers } from '@sim/testing/mocks/logger.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { decryptSecret, decryptSecretJson, encryptSecret } from '@/lib/core/security/encryption'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

vi.mock('@sim/logger', async () => (await import('@sim/testing/mocks/logger.mock')).loggerMock)
vi.mock('@/lib/core/config/env', async () => (await import('@sim/testing/mocks/env.mock')).envMock)

const PLAINTEXT = 'stored-secret-plaintext'
const OTHER_KEY = Buffer.from('e'.repeat(64), 'hex')
const ownKey = () => Buffer.from(process.env.ENCRYPTION_KEY ?? '', 'hex')
const userId = `decryption-failure-${generateId()}`
const accountId = generateId()

/** Text that would reveal why a decryption failed, or what it was decrypting. */
const FORBIDDEN_IN_OUTPUT = [
  PLAINTEXT,
  'Unsupported state',
  'Unexpected token',
  'not valid JSON',
  'authenticate data',
  'Invalid initialization vector',
  'authentication tag',
  'ENCRYPTION_KEY',
  'iv:encrypted:authTag',
  'enc:v1:',
  '    at ',
]

interface FailureCase {
  flow: 'secret' | 'json-secret' | 'account-token'
  name: string
  reason: SecretDecryptionFailure
  prepare: () => Promise<string>
}

const flipLast = (hex: string) => `${hex.slice(0, -1)}${hex.endsWith('0') ? '1' : '0'}`
const tamperTag = (value: string) => {
  const parts = value.split(':')
  parts[parts.length - 1] = flipLast(parts[parts.length - 1])
  return parts.join(':')
}

const cases: FailureCase[] = [
  {
    flow: 'secret',
    name: 'malformed value',
    reason: 'malformed',
    prepare: async () => 'not-an-encrypted-value',
  },
  {
    flow: 'secret',
    name: 'encrypted under another key',
    reason: 'auth-failed',
    prepare: async () => (await encrypt(PLAINTEXT, OTHER_KEY)).encrypted,
  },
  {
    flow: 'secret',
    name: 'tampered auth tag',
    reason: 'auth-failed',
    prepare: async () => tamperTag((await encryptSecret(PLAINTEXT)).encrypted),
  },
  {
    flow: 'secret',
    name: 'no usable key',
    reason: 'key-unavailable',
    prepare: async () => {
      const { encrypted } = await encryptSecret(PLAINTEXT)
      setEnv({ ENCRYPTION_KEY: '' })
      return encrypted
    },
  },
  {
    flow: 'json-secret',
    name: 'decrypts to text that is not JSON',
    reason: 'malformed',
    prepare: async () => (await encryptSecret(`not-json-${PLAINTEXT}`)).encrypted,
  },
  {
    flow: 'account-token',
    name: 'sealed under another key',
    reason: 'wrong-key',
    prepare: async () => seal(PLAINTEXT, OTHER_KEY, 'account.access_token'),
  },
  {
    flow: 'account-token',
    name: 'sealed for another column',
    reason: 'auth-failed',
    prepare: async () => seal(PLAINTEXT, ownKey(), 'account.id_token'),
  },
  {
    flow: 'account-token',
    name: 'tampered auth tag',
    reason: 'auth-failed',
    prepare: async () => tamperTag(seal(PLAINTEXT, ownKey(), 'account.access_token')),
  },
  {
    flow: 'account-token',
    name: 'no usable key',
    reason: 'key-unavailable',
    prepare: async () => {
      const sealed = seal(PLAINTEXT, ownKey(), 'account.access_token')
      vi.stubEnv('ENCRYPTION_KEY', '')
      return sealed
    },
  },
]

/** A route that reads one stored secret the way production code does, behind the real boundary. */
function routeReading(flow: FailureCase['flow'], stored: string) {
  return withRouteHandler(async () => {
    if (flow === 'secret') {
      await decryptSecret(stored)
    } else if (flow === 'json-secret') {
      await decryptSecretJson(stored)
    } else {
      await db.select().from(account).where(eq(account.id, accountId))
    }
    return NextResponse.json({ ok: true })
  })
}

/**
 * Every argument any logger received, as one string to search. Errors are expanded the way the real
 * logger writes them (message, stack, cause), which plain `JSON.stringify` would drop.
 */
function loggedText(): string {
  return JSON.stringify(
    getAllMockLoggers().flatMap((logger) =>
      Object.values(logger).flatMap((method) =>
        vi.isMockFunction(method) ? method.mock.calls : []
      )
    ),
    (_, value: unknown) =>
      value instanceof Error
        ? { name: value.name, message: value.message, stack: value.stack, cause: value.cause }
        : value
  )
}

const report: Record<string, unknown>[] = []

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Decryption Failure',
    email: `${userId}@example.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(account).values({
    id: accountId,
    userId,
    accountId: generateId(),
    providerId: 'google',
    accessToken: PLAINTEXT,
    createdAt: now,
    updatedAt: now,
  })
})

afterAll(async () => {
  await db.delete(user).where(eq(user.id, userId))
  if (process.env.DECRYPTION_FAILURE_REPORT_PATH) {
    writeFileSync(process.env.DECRYPTION_FAILURE_REPORT_PATH, JSON.stringify(report, null, 2))
  }
})

beforeEach(() => {
  vi.unstubAllEnvs()
  resetEnvMock()
  setEnv({ ENCRYPTION_KEY: process.env.ENCRYPTION_KEY })
  for (const logger of getAllMockLoggers()) {
    for (const method of Object.values(logger)) if (vi.isMockFunction(method)) method.mockClear()
  }
})

describe('a stored secret that does not decrypt', () => {
  it('still reads a valid stored token and secret', async () => {
    const { encrypted } = await encryptSecret(PLAINTEXT)
    await expect(decryptSecret(encrypted)).resolves.toEqual({ decrypted: PLAINTEXT })
    const [row] = await db.select().from(account).where(eq(account.id, accountId))
    expect(row.accessToken).toBe(PLAINTEXT)
  })

  it.each(cases)(
    '$flow: $name answers the generic error and logs only "$reason"',
    async (testCase) => {
      const stored = await testCase.prepare()
      if (testCase.flow === 'account-token') {
        await db.update(account).set({ accessToken: stored }).where(eq(account.id, accountId))
      }

      const response = await routeReading(testCase.flow, stored)(
        new NextRequest('http://localhost/api/decryption-failure'),
        {}
      )
      const body = await response.json()
      const logs = loggedText()
      report.push({
        flow: testCase.flow,
        case: testCase.name,
        status: response.status,
        body,
        logs: JSON.parse(logs),
      })

      expect(response.status).toBe(500)
      expect(body).toEqual({ error: 'Internal server error', requestId: expect.any(String) })
      expect(logs).toContain(`"reason":"${testCase.reason}"`)
      for (const text of [...FORBIDDEN_IN_OUTPUT, stored]) {
        expect(JSON.stringify(body)).not.toContain(text)
        expect(logs).not.toContain(text)
      }
    }
  )
})
