import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, isValidUuid } from '@sim/utils/id'
import { getRedisClient } from '@/lib/core/config/redis'
import { parseCredentialGroupReturnUrl } from '@/lib/credential-groups/return-url'

/**
 * Server-held "Return to Slack" destinations for the completion page. A connect flow that ends on
 * `/credential-groups/complete` stores its validated return URL here, bound to the signed-in
 * person, and passes only the opaque ID in the redirect; the page never reads a destination from
 * its own query, so a crafted completion link cannot show a return button.
 */

const logger = createLogger('CredentialGroupCompletionReturn')

const COMPLETION_RETURN_TTL_MS = 30 * 60 * 1000

interface StoredCompletionReturn {
  userId: string
  returnUrl: string
}

function completionReturnKey(returnId: string): string {
  return `credential-group:completion-return:${sha256Hex(returnId)}`
}

/**
 * Stores where `userId` may return to once their connection finishes. Returns the opaque ID for
 * the completion redirect, or undefined when there is no allowed destination to keep or it could
 * not be stored.
 */
export async function createCredentialGroupCompletionReturn(input: {
  userId: string
  returnUrl: string | undefined
}): Promise<string | undefined> {
  const returnUrl = input.returnUrl ? parseCredentialGroupReturnUrl(input.returnUrl)?.href : null
  if (!returnUrl || !input.userId) return undefined
  const returnId = generateId()
  const stored: StoredCompletionReturn = { userId: input.userId, returnUrl }
  try {
    await getRedisClient().set(
      completionReturnKey(returnId),
      JSON.stringify(stored),
      'PX',
      COMPLETION_RETURN_TTL_MS
    )
    return returnId
  } catch (error) {
    /** The connection already finished; losing the return button must not fail it. */
    logger.warn('Failed to store credential group completion return', {
      error: getErrorMessage(error),
    })
    return undefined
  }
}

/** The destination stored under `returnId` for `userId`, or undefined for anyone else. */
export async function readCredentialGroupCompletionReturn(input: {
  returnId: string | undefined
  userId: string | undefined
}): Promise<string | undefined> {
  if (!input.returnId || !isValidUuid(input.returnId) || !input.userId) return undefined
  const raw = await getRedisClient().get(completionReturnKey(input.returnId))
  if (!raw) return undefined
  const stored: unknown = JSON.parse(raw)
  if (!stored || typeof stored !== 'object') return undefined
  const { userId, returnUrl } = stored as Partial<StoredCompletionReturn>
  if (userId !== input.userId || typeof returnUrl !== 'string') return undefined
  return parseCredentialGroupReturnUrl(returnUrl)?.href
}
