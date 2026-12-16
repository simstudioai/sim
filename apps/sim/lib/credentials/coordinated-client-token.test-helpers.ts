import { createHash } from 'node:crypto'
import { db } from '@sim/db'
import { clientCredentialToken } from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { eq, like, or } from 'drizzle-orm'
import { afterAll, afterEach, vi } from 'vitest'
import { decryptSecret } from '@/lib/core/security/encryption'
import type { CoordinatedClientTokenInput } from '@/lib/credentials/coordinated-client-token'
import { TokenServiceAccountValidationError } from '@/lib/credentials/token-service-accounts/errors'

/** Per-run key namespace, so token rows never collide with other runs. */
export const NAMESPACE = `fixture${generateId().replaceAll('-', '')}`
/** Key prefixes whose rows teardown deletes; tests add any extra namespace they write under. */
export const ownedKeyPrefixes = new Set<string>([`${NAMESPACE}:`])

/** Hex SHA-256 of the value's JSON encoding, as the store hashes application identities. */
export function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** The stored row key prefix for an application: `namespace:sha256(application)`. */
export function applicationKey(namespace: string, application: readonly string[]): string {
  return `${namespace}:${sha256Json(application)}`
}

/** Reads a token row by id with its secret decrypted into `decrypted`; throws when absent. */
export async function readStoredRow(id: string) {
  const [row] = await db
    .select()
    .from(clientCredentialToken)
    .where(eq(clientCredentialToken.id, id))
    .limit(1)
  if (!row) throw new Error('Expected a stored row')
  return { ...row, decrypted: (await decryptSecret(row.encryptedValue)).decrypted }
}

/** A provider that issues numbered tokens per application and counts every exchange. */
export function provider(application: string) {
  let issued = 0
  const exchange = vi.fn(async () => {
    await sleep(10)
    issued++
    return {
      accessToken: `${application}:token-${issued}`,
      expiresAt: new Date(Date.now() + 3_600_000),
    }
  })
  return { exchange }
}

/** Token input for `application` under this file's namespace, minting with `clientSecret`. */
export function input(
  application: string,
  exchange: CoordinatedClientTokenInput['exchange'],
  clientSecret = 'secret-1'
): CoordinatedClientTokenInput {
  return { namespace: NAMESPACE, application: [application], clientSecret, step: 'mint', exchange }
}

/** An exchange that always fails with a 401 `invalid_credentials` error. */
export function rejecting() {
  return vi.fn(async () => {
    throw new TokenServiceAccountValidationError('invalid_credentials', 401, { step: 'mint' })
  })
}

/**
 * An exchange that always fails with `provider_unavailable` at `status`, optionally carrying a
 * retry-after hint.
 */
export function failing(status: number, retryAfterMs?: number) {
  return vi.fn(async (): Promise<{ accessToken: string; expiresAt: Date }> => {
    throw new TokenServiceAccountValidationError(
      'provider_unavailable',
      status,
      { step: 'mint' },
      {
        retryAfterMs,
      }
    )
  })
}

/**
 * Reads, decrypted, the single failure row stored for `application`; throws unless exactly one
 * exists.
 */
export async function failureRowOf(application: string) {
  const rows = await db
    .select()
    .from(clientCredentialToken)
    .where(like(clientCredentialToken.id, `${applicationKey(NAMESPACE, [application])}:%`))
  if (rows.length !== 1) throw new Error(`Expected one failure row, found ${rows.length}`)
  return readStoredRow(rows[0].id)
}

/** The previous build's failure decoders, which must keep accepting every failure this build stores. */
export const previousBuildDecodesFailure = {
  coordinated: (value: unknown) =>
    isRecordLike(value) &&
    typeof value.code === 'string' &&
    [
      'invalid_credentials',
      'grant_not_permitted',
      'site_not_found',
      'provider_unavailable',
    ].includes(value.code) &&
    typeof value.status === 'number',
  vantaBeforeCoordination: (value: unknown) =>
    isRecordLike(value) &&
    (value.code === 'invalid_credentials' || value.code === 'provider_unavailable') &&
    typeof value.status === 'number',
}

/** Unstubs globals after each test and deletes every token row this file's namespaces own. */
export function cleanUpStoredTokens() {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    await db
      .delete(clientCredentialToken)
      .where(
        or(...[...ownedKeyPrefixes].map((prefix) => like(clientCredentialToken.id, `${prefix}%`)))
      )
  })
}
