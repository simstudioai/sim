import { toStringOrNull } from '@sim/utils/coerce'
import { z } from 'zod'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { describeDuoHttpFailure } from '@/tools/duo/failure'
import { prepareDuoRequest } from '@/tools/duo/request'
import type { DuoAuthParams, DuoConfirmation, DuoPasscodeCheck } from '@/tools/duo/types'
import { duoFields, readDuoRecord } from '@/tools/duo/utils'
import { readAuthOutcome } from '@/tools/duo/verification'

const MAX_RESPONSE_BYTES = 1024 * 1024
const PREAUTH_TIMEOUT_MS = 15_000
/** Duo gives a person about 60 seconds to answer, and holds the request open until then. */
const PROMPT_TIMEOUT_MS = 90_000

const text = z.string().min(1)
const promptShape = {
  accessToken: text,
  domain: text,
  providerWorkspaceId: text,
  person: z.union([z.object({ username: text }), z.object({ user_id: text })]),
  ipAddress: text.optional(),
}

export const duoPromptSchema = z.object({
  ...promptShape,
  factor: z.enum(['push', 'phone']),
  device: text,
  wait: z.boolean(),
  pushType: text.optional(),
  pushInfo: z.string().max(19_999, 'Push details are too long').optional(),
  displayUsername: text.optional(),
})

export const duoPasscodeSchema = z.object({
  ...promptShape,
  factor: z.literal('passcode'),
  passcode: text,
})

type DuoPasscodeInput = z.infer<typeof duoPasscodeSchema>
type DuoConfirmationInput = z.infer<typeof duoPromptSchema> | DuoPasscodeInput

export class DuoOperationError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'DuoOperationError'
  }
}

async function callDuo(
  auth: DuoAuthParams,
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  signal: AbortSignal | undefined
): Promise<Record<string, unknown>> {
  const request = prepareDuoRequest(auth, 'POST', { path, body })
  const timeout = AbortSignal.timeout(timeoutMs)
  const callSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await outboundFetch(request.url, {
    method: 'POST',
    headers: request.headers(),
    body: request.body,
    redirect: 'error',
    signal: callSignal,
  }).catch((error: unknown) => {
    if (timeout.aborted && !signal?.aborted) {
      throw new DuoOperationError('Duo did not answer in time', 504)
    }
    throw error
  })
  const json = () =>
    readResponseJsonWithLimit(response, {
      maxBytes: MAX_RESPONSE_BYTES,
      label: 'Duo response',
      signal: callSignal,
    })
  if (!response.ok) {
    const failure = describeDuoHttpFailure(response.status, await json().catch(() => undefined))
    throw new DuoOperationError(
      failure ?? `Duo answered with status ${response.status}`,
      response.status
    )
  }
  return readDuoRecord({ json })
}

/** What Duo needs to know about how the person confirms. */
function factorFields(input: DuoConfirmationInput): Record<string, unknown> {
  switch (input.factor) {
    case 'passcode':
      return { passcode: input.passcode }
    case 'phone':
      return { device: input.device }
    case 'push':
      return duoFields({
        device: input.device,
        type: input.pushType,
        pushinfo: input.pushInfo,
        display_username: input.displayUsername,
      })
  }
}

/**
 * Asks Duo to check one person and reports whether they really confirmed.
 *
 * Duo's preauth runs first, because Duo lets some people through without asking them: a user in
 * bypass status, or a policy that skips MFA. Only preauth reliably says so, so anything but `auth`
 * ends here, unprompted and unverified.
 */
export async function confirmPerson(
  input: DuoConfirmationInput,
  signal?: AbortSignal
): Promise<DuoConfirmation> {
  const person = { ...input.person, ...duoFields({ ipaddr: input.ipAddress }) }
  const preauth = await callDuo(
    input,
    '/auth/v2/preauth',
    // Declaring support makes Duo enforce a Verified Duo Push policy instead of ignoring it.
    { ...person, ...(input.factor === 'push' ? { client_supports_verified_push: '1' } : {}) },
    PREAUTH_TIMEOUT_MS,
    signal
  )
  const unprompted = (result: string, statusMessage: string | null): DuoConfirmation => ({
    verified: false,
    prompted: false,
    result,
    status: toStringOrNull(preauth.result),
    statusMessage,
    txid: null,
    verificationCode: null,
  })
  if (preauth.result !== 'auth') {
    return unprompted('not_prompted', toStringOrNull(preauth.status_msg))
  }

  const wait = input.factor === 'passcode' || input.wait
  const verifiedPushTxid = input.factor === 'push' ? toStringOrNull(preauth.txid) : null
  if (verifiedPushTxid && wait) {
    return unprompted(
      'verified_push_required',
      'Duo requires this person to type a code into Duo Mobile. Turn off Wait for Response, show them the verification code, then use Get Push Status.'
    )
  }

  const auth = await callDuo(
    input,
    '/auth/v2/auth',
    {
      ...person,
      factor: input.factor,
      ...factorFields(input),
      ...(verifiedPushTxid ? { txid: verifiedPushTxid } : {}),
      ...(wait ? {} : { async: '1' }),
    },
    PROMPT_TIMEOUT_MS,
    signal
  )
  if (wait) {
    return { ...readAuthOutcome(auth), prompted: true, txid: null, verificationCode: null }
  }

  if (typeof auth.txid !== 'string' || !auth.txid) {
    throw new Error('Duo returned an unexpected response without a transaction ID')
  }
  return {
    verified: false,
    prompted: true,
    result: 'waiting',
    status: null,
    statusMessage: null,
    txid: auth.txid,
    verificationCode: verifiedPushTxid ? toStringOrNull(preauth.verification_code) : null,
  }
}

/**
 * Asks Duo to check a passcode. Reported as `accepted`, never as `verified`: Duo takes a bypass
 * code as a passcode without saying so, so an accepted one is not a person's approval.
 */
export async function checkPasscode(
  input: DuoPasscodeInput,
  signal?: AbortSignal
): Promise<DuoPasscodeCheck> {
  const { verified, prompted, result, status, statusMessage } = await confirmPerson(input, signal)
  return { accepted: verified, checked: prompted, result, status, statusMessage }
}
