import { isModelProviderHidden } from '@/lib/core/config/model-providers'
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
 * The model a Pi block runs in place of a retired one: its catalog successor when Pi can run it.
 * Otherwise Pi keeps the configured model, so `undefined`. The handler, its permission check and
 * notice, and the block's badge all read this one answer.
 */
export function getPiModelSuccessor(model: string): string | undefined {
  const successor = getModelSuccessor(model)
  return successor && isRunnableOnPi(successor) ? successor : undefined
}

/** Whether a Pi block set to `model` can run: Pi runs it, or runs its successor in its place. */
export function piRunsModel(model: string): boolean {
  return isRunnableOnPi(model) || getPiModelSuccessor(model) !== undefined
}
