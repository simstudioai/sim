import { GleanUnreadableError, unlessDenied } from '@/lib/glean/errors'
import { ConnectorSourceError } from '@/connectors/source-error'

/** With more than this, it is Glean that fails and not one of its items. */
const MAX_FAILED_ITEMS = 2

/**
 * For what a listing reads of each item by itself. One that fails gives undefined, so that the rest
 * is listed all the same and it waits by itself when it is read.
 *
 * @throws What says nothing of the one item, such as a lost sign-in, and once too many have failed.
 */
export function createDetailReads(): <T>(read: () => Promise<T>) => Promise<T | undefined> {
  let failures = 0
  return async (read) => {
    try {
      return await unlessDenied(read)
    } catch (error) {
      /** A lasting answer, such as one that is too large, tells nothing of the other items. */
      if (error instanceof GleanUnreadableError) return undefined
      const mayBeOfThisItem =
        error instanceof ConnectorSourceError && error.category === 'provider_unavailable'
      if (!mayBeOfThisItem || ++failures > MAX_FAILED_ITEMS) throw error
      return undefined
    }
  }
}

/** Why Glean refuses a kind for good, going by one request for it; null if it does not say so. */
export async function refusalOf(request: () => Promise<unknown>): Promise<string | null> {
  try {
    await request()
    return null
  } catch (error) {
    /** Anything else may pass, and is the listing's to deal with. */
    if (!(error instanceof GleanUnreadableError)) return null
    return ['missing_scope', 'toolset_disabled'].includes(error.reason) ? error.detail : null
  }
}
