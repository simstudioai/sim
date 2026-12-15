import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { generateId } from '@sim/utils/id'
import type { z } from 'zod'
import { env } from '@/lib/core/config/env'
import { CREDENTIAL_DRAFT_TTL_MS } from '@/lib/credentials/draft-constants'

/** Fields every signed state carries, which {@link createSignedOAuthState} fills in. */
interface SignedOAuthStateEnvelope {
  v: 1
  nonce: string
  userId: string
  issuedAt: number
}

/** One provider's signed OAuth state format. */
export interface SignedOAuthStateFormat<T extends SignedOAuthStateEnvelope> {
  /** Mixed into the signature, so a state signed for another provider with the same key never verifies here. */
  label: string
  /** Names the provider in error messages. */
  providerName: string
  /** Validates the decoded payload, envelope fields included. */
  schema: z.ZodType<T>
}

function signState(label: string, encoded: string): string {
  return hmacSha256Hex(`${label}:${encoded}`, env.BETTER_AUTH_SECRET)
}

/** Creates a signed, user-bound state token that expires with the credential draft. */
export function createSignedOAuthState<T extends SignedOAuthStateEnvelope>(
  format: SignedOAuthStateFormat<T>,
  payload: Omit<T, 'v' | 'nonce' | 'issuedAt'>
): string {
  const envelope: Omit<SignedOAuthStateEnvelope, 'userId'> = {
    v: 1,
    nonce: generateId(),
    issuedAt: Date.now(),
  }
  const encoded = Buffer.from(JSON.stringify({ ...payload, ...envelope }), 'utf8').toString(
    'base64url'
  )
  return `${encoded}.${signState(format.label, encoded)}`
}

/** Verifies state integrity, ownership, and age before returning what it binds. */
export function parseSignedOAuthState<T extends SignedOAuthStateEnvelope>(
  format: SignedOAuthStateFormat<T>,
  params: { state: string; userId: string }
): T {
  const { providerName } = format
  const [encoded, signature, extra] = params.state.split('.')
  if (!encoded || !signature || extra !== undefined) {
    throw new Error(`${providerName} OAuth state is malformed`)
  }
  if (!safeCompare(signature, signState(format.label, encoded))) {
    throw new Error(`${providerName} OAuth state signature is invalid`)
  }
  const state = format.schema.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')))
  if (state.userId !== params.userId) {
    throw new Error(`${providerName} OAuth state belongs to a different user`)
  }
  const ageMs = Date.now() - state.issuedAt
  if (ageMs < 0 || ageMs > CREDENTIAL_DRAFT_TTL_MS) {
    throw new Error(`${providerName} OAuth state is expired`)
  }
  return state
}
