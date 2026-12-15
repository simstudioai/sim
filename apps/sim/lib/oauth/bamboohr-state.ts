import { z } from 'zod'
import {
  createSignedOAuthState,
  parseSignedOAuthState,
  type SignedOAuthStateFormat,
} from '@/lib/oauth/signed-state'

const bambooHROAuthStateSchema = z.object({
  v: z.literal(1),
  nonce: z.string().min(1),
  userId: z.string().min(1),
  companyDomain: z.string().min(1),
  draftId: z.string().min(1),
  returnUrl: z.string().min(1).optional(),
  issuedAt: z.number().int(),
})

const BAMBOOHR_OAUTH_STATE: SignedOAuthStateFormat<z.output<typeof bambooHROAuthStateSchema>> = {
  label: 'bamboohr-oauth-state',
  providerName: 'BambooHR',
  schema: bambooHROAuthStateSchema,
}

type BambooHROAuthState = Pick<
  z.output<typeof bambooHROAuthStateSchema>,
  'userId' | 'companyDomain' | 'draftId' | 'returnUrl'
>

/**
 * Creates a signed state token. BambooHR's callback names neither the company nor a signature of
 * its own, so this token is all that binds the callback to the user and the company they chose.
 */
export function createBambooHROAuthState(state: BambooHROAuthState): string {
  return createSignedOAuthState(BAMBOOHR_OAUTH_STATE, state)
}

/** Verifies state integrity, ownership, and age before returning what it binds. */
export function parseBambooHROAuthState(params: {
  state: string
  userId: string
}): BambooHROAuthState {
  return parseSignedOAuthState(BAMBOOHR_OAUTH_STATE, params)
}
