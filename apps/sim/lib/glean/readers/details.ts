import { z } from 'zod'
import { GleanUnreadableError, unlessDenied } from '@/lib/glean/errors'
import { GLEAN_KIND_REFUSALS, type GleanKindReadability } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

/** A date Glean wrote some other way is done without. */
export const gleanInstant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .nullish()
  .transform((value) => value ?? undefined)
  .catch(undefined)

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
      // A lasting answer, such as one that is too large, tells nothing of the other items.
      if (error instanceof GleanUnreadableError) return undefined
      const mayBeOfThisItem =
        error instanceof ConnectorSourceError && error.category === 'provider_unavailable'
      if (!mayBeOfThisItem || ++failures > MAX_FAILED_ITEMS) throw error
      return undefined
    }
  }
}

/** Whether Glean gives a kind, going by one request for it. Only what it refuses for good is told. */
export async function readabilityOf(
  request: () => Promise<unknown>
): Promise<GleanKindReadability> {
  try {
    await request()
  } catch (error) {
    // Anything else may pass, and is the listing's to deal with.
    if (error instanceof GleanUnreadableError) {
      const reason = GLEAN_KIND_REFUSALS.find((refusal) => refusal === error.reason)
      if (reason) return { ok: false, reason, detail: error.detail }
    }
  }
  return { ok: true }
}
