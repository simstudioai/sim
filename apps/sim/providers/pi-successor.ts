import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { PI_STAND_IN_MODELS } from '@/providers/default-model'
import { isModelBlacklisted } from '@/providers/model-blacklist'
import { findProviderFromModel, getModelSuccessor } from '@/providers/models'
import { resolvePiModelId } from '@/providers/pi-providers'

/** Whether Pi's pinned catalog lists `model` and the deployment does not hide or blacklist it. */
function isRunnableOnPi(model: string): boolean {
  const provider = findProviderFromModel(model)
  return (
    provider !== null &&
    !isModelProviderHidden(provider) &&
    !isModelBlacklisted(model) &&
    resolvePiModelId(provider, model) !== undefined
  )
}

/**
 * The model a Pi block runs in place of a retired one: the catalog successor when Pi can run it,
 * else the successor's Pi stand-in ({@link PI_STAND_IN_MODELS}) when Pi can run that. Otherwise
 * Pi keeps the configured model, so `undefined`. The handler, its permission check and notice,
 * and the block's badge all read this one answer.
 */
export function getPiModelSuccessor(model: string): string | undefined {
  const successor = getModelSuccessor(model)
  if (!successor) return undefined
  return [successor, PI_STAND_IN_MODELS[successor]].find(
    (candidate): candidate is string => candidate !== undefined && isRunnableOnPi(candidate)
  )
}
