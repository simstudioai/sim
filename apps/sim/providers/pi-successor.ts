import { PI_STAND_IN_MODELS } from '@/providers/default-model'
import { getModelSuccessor } from '@/providers/models'
import { resolvePiModelId } from '@/providers/pi-providers'
import { getProviderFromModel } from '@/providers/utils'

/**
 * The model a Pi block runs in place of a retired one: the catalog successor when Pi's pinned
 * catalog lists it, else the successor's Pi stand-in ({@link PI_STAND_IN_MODELS}) when Pi lists
 * that. Otherwise Pi keeps the configured model, so `undefined`. The handler, its permission
 * check and notice, and the block's badge all read this one answer.
 */
export function getPiModelSuccessor(model: string): string | undefined {
  const successor = getModelSuccessor(model)
  if (!successor) return undefined
  return [successor, PI_STAND_IN_MODELS[successor]].find(
    (candidate) =>
      candidate !== undefined && resolvePiModelId(getProviderFromModel(candidate), candidate)
  )
}
