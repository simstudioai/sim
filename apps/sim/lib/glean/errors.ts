import { describeError } from '@sim/utils/errors'
import type { GleanUnreadableReason } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

/**
 * A lasting answer: asking again gives the same one until Glean or its settings change.
 * `detail` names a tool, a field, a type of item or a limit, and never anything written in an item.
 */
export class GleanUnreadableError extends Error {
  constructor(
    readonly reason: GleanUnreadableReason,
    readonly detail: string
  ) {
    super(detail)
    this.name = 'GleanUnreadableError'
  }
}

/** Glean says the item does not exist, or no longer does, or it holds nothing to bring. */
export class GleanGoneError extends Error {
  constructor() {
    super('Glean no longer has this item')
    this.name = 'GleanGoneError'
  }
}

/** Holds what the token source threw, so nothing on the way out takes it for an answer of Glean's. */
export class GleanTokenFailure extends Error {
  constructor(readonly failure: unknown) {
    super('Getting the Glean token failed')
    this.name = 'GleanTokenFailure'
  }
}

/** A tool answered with a failure that may pass: throttling, or one it did not explain. */
export class GleanToolError extends ConnectorSourceError {
  constructor(
    readonly tool: string,
    category: 'rate_limit' | 'provider_unavailable'
  ) {
    super(`Glean's ${tool} tool failed`, category === 'rate_limit' ? 429 : 502, category)
    this.name = 'GleanToolError'
  }
}

/**
 * What may be logged of a failure: its kind and code, never a message, which can hold Glean's own
 * text, the arguments sent to it, or what a failed query was given.
 */
export function gleanFailureFields(error: unknown) {
  if (error instanceof GleanUnreadableError) {
    return { errorType: 'unreadable', unreadableReason: error.reason }
  }
  if (!(error instanceof ConnectorSourceError)) {
    const { name, code } = describeError(error)
    return { errorType: 'unexpected', name, code }
  }
  return {
    errorType: error instanceof GleanToolError ? 'tool' : 'source',
    tool: error instanceof GleanToolError ? error.tool : undefined,
    category: error.category,
    connectorStatus: error.status,
  }
}

/**
 * Glean is throttling or not answering, after the retries are spent. `getRetryAfterMs` reads the
 * wait Glean stated, when it stated one.
 */
export function createGleanTransientError(
  category: 'rate_limit' | 'provider_unavailable',
  options: { retryAfterMs?: number } = {}
): ConnectorSourceError {
  const error = new ConnectorSourceError(
    category === 'rate_limit' ? 'Glean is limiting requests' : 'Glean is not answering',
    category === 'rate_limit' ? 429 : 503,
    category
  )
  return Object.assign(error, { retryAfterMs: options.retryAfterMs })
}

/**
 * For what an item can do without. A refusal leaves it out, and so does a tool that failed every
 * time it was tried, which would otherwise keep the rest of the item from ever coming over.
 * Throttling, outages and a lost sign-in are still thrown.
 */
export async function unlessWithheld<T>(
  read: () => Promise<T>
): Promise<{ value: T; failure?: undefined } | { value?: undefined; failure: Error }> {
  try {
    return { value: await read() }
  } catch (error) {
    const withheld =
      (error instanceof GleanToolError && error.category !== 'rate_limit') ||
      (error instanceof GleanUnreadableError && error.reason !== 'too_large')
    if (withheld) return { failure: error }
    throw error
  }
}

/**
 * For what would leave an item wrong if it went missing unnoticed, such as its full text: only a
 * refusal leaves it out, and a tool that failed is thrown so the item is tried again.
 */
export async function unlessRefused<T>(read: () => Promise<T>) {
  const result = await unlessWithheld(read)
  if (result.failure instanceof GleanToolError) throw result.failure
  return result
}

/**
 * For a question Glean may well say no to, about one thing among many: undefined when it refuses,
 * rejects the request or does not have the thing. What may pass is still thrown.
 */
export async function unlessDenied<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return (await unlessRefused(read)).value
  } catch (error) {
    const denied =
      error instanceof GleanGoneError ||
      (error instanceof ConnectorSourceError && error.category === 'request_rejected')
    if (denied) return undefined
    throw error
  }
}
