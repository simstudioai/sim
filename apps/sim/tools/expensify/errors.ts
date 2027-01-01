import { isRecordLike } from '@sim/utils/object'
import { truncateAtCodePoint } from '@sim/utils/string'

const MAX_MESSAGE_LENGTH = 500

/**
 * The message of an Expensify failure: `{ responseMessage, responseCode }`, as a parsed object or
 * as the text Expensify sends it in (`text/plain`). `undefined` for anything else.
 * https://integrations.expensify.com/Integration-Server/doc/#request-format
 */
export function describeExpensifyError(data: unknown): string | undefined {
  let reply = data
  if (typeof reply === 'string') {
    try {
      reply = JSON.parse(reply)
    } catch {
      return undefined
    }
  }
  if (!isRecordLike(reply)) return undefined
  const code = typeof reply.responseCode === 'number' ? reply.responseCode : undefined
  const message =
    typeof reply.responseMessage === 'string' && reply.responseMessage.trim()
      ? truncateAtCodePoint(reply.responseMessage.trim(), MAX_MESSAGE_LENGTH)
      : undefined
  if (code === undefined && message === undefined) return undefined
  if (code === 401) {
    return 'Expensify rejected the partner user ID and secret. Check the saved Expensify credential.'
  }
  const detail = message ?? 'Expensify request failed'
  return code === undefined ? detail : `${detail} (Expensify response code ${code})`
}
