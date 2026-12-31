import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { generateId } from '@sim/utils/id'
import { z } from 'zod'
import { env } from '@/lib/core/config/env'
import { CREDENTIAL_DRAFT_TTL_MS } from '@/lib/credentials/draft-constants'

const bambooHROAuthStateSchema = z.object({
  v: z.literal(1),
  nonce: z.string().min(1),
  userId: z.string().min(1),
  companyDomain: z.string().min(1),
  draftId: z.string().min(1),
  returnUrl: z.string().min(1).optional(),
  issuedAt: z.number().int(),
})

type BambooHROAuthState = Pick<
  z.output<typeof bambooHROAuthStateSchema>,
  'userId' | 'companyDomain' | 'draftId' | 'returnUrl'
>

/** The label keeps another provider's state, signed with the same key, from verifying here. */
function signState(encoded: string): string {
  return hmacSha256Hex(`bamboohr-oauth-state:${encoded}`, env.BETTER_AUTH_SECRET)
}

/**
 * Creates a signed state token. BambooHR's callback names neither the company nor a signature of
 * its own, so this token is all that binds the callback to the user and the company they chose.
 */
export function createBambooHROAuthState(state: BambooHROAuthState): string {
  const payload: z.input<typeof bambooHROAuthStateSchema> = {
    ...state,
    v: 1,
    nonce: generateId(),
    issuedAt: Date.now(),
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${encoded}.${signState(encoded)}`
}

/** Verifies state integrity, ownership, and age before returning what it binds. */
export function parseBambooHROAuthState(params: {
  state: string
  userId: string
}): BambooHROAuthState {
  const [encoded, signature, extra] = params.state.split('.')
  if (!encoded || !signature || extra !== undefined) {
    throw new Error('BambooHR OAuth state is malformed')
  }
  if (!safeCompare(signature, signState(encoded))) {
    throw new Error('BambooHR OAuth state signature is invalid')
  }
  const state = bambooHROAuthStateSchema.parse(
    JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  )
  if (state.userId !== params.userId) {
    throw new Error('BambooHR OAuth state belongs to a different user')
  }
  const ageMs = Date.now() - state.issuedAt
  if (ageMs < 0 || ageMs > CREDENTIAL_DRAFT_TTL_MS) {
    throw new Error('BambooHR OAuth state is expired')
  }
  return state
}
