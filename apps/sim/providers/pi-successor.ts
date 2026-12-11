import { getModelSuccessor } from '@/providers/models'
import { resolvePiModelId } from '@/providers/pi-providers'
import { getProviderFromModel } from '@/providers/utils'

/**
 * The model a Pi block runs in place of a retired one: the catalog successor, but only when Pi's
 * pinned catalog lists it. Otherwise Pi keeps the configured model, so `undefined`. The handler,
 * its permission check and notice, and the block's badge all read this one answer.
 */
export function getPiModelSuccessor(model: string): string | undefined {
  const successor = getModelSuccessor(model)
  return successor && resolvePiModelId(getProviderFromModel(successor), successor)
    ? successor
    : undefined
}
