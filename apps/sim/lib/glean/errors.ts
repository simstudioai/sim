import type { GleanUnreadableReason } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

/**
 * A lasting answer: asking again gives the same one until Glean or its settings change.
 * `detail` names a tool, a field or a limit, and never holds anything Glean returned.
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

/** Glean says the item does not exist, or no longer does. */
export class GleanGoneError extends Error {
  constructor() {
    super('Glean no longer has this item')
    this.name = 'GleanGoneError'
  }
}

/** A tool ran and reported a failure without saying why, so it may pass. */
export class GleanToolError extends ConnectorSourceError {
  constructor(tool: string) {
    super(`Glean's ${tool} tool failed`, 502, 'provider_unavailable')
    this.name = 'GleanToolError'
  }
}

/**
 * Glean is throttling or not answering, after the retries are spent. `getRetryAfterMs` reads the
 * wait Glean stated, when it stated one.
 */
export function createGleanTransientError(
  category: 'rate_limit' | 'provider_unavailable',
  options: { status?: number; retryAfterMs?: number } = {}
): ConnectorSourceError {
  const error = new ConnectorSourceError(
    category === 'rate_limit' ? 'Glean is limiting requests' : 'Glean is not answering',
    options.status ?? (category === 'rate_limit' ? 429 : 503),
    category
  )
  return options.retryAfterMs === undefined
    ? error
    : Object.assign(error, { retryAfterMs: options.retryAfterMs })
}
