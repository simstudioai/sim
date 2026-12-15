import type { DeploymentShape } from '@/lib/api/contracts/workspaces'
import { resolveDeploymentShape } from '@/lib/core/config/deployment-shape'
import {
  resolveDeploymentDefaultModel,
  resolvePiDefaultModel,
} from '@/providers/deployment-default-model'

/**
 * The deployment shape the server hands the browser: {@link resolveDeploymentShape} plus the
 * fields resolved against the model catalog. Those cannot live in `resolveDeploymentShape`
 * itself, which browser modules import, without pulling the whole catalog into every page's
 * bundle. Every surface that projects or seeds a shape for the browser builds it here.
 */
export function resolveServerDeploymentShape(): DeploymentShape {
  const piDefaultModel = resolvePiDefaultModel()
  return {
    ...resolveDeploymentShape(),
    defaultModel: resolveDeploymentDefaultModel(),
    ...(piDefaultModel ? { piDefaultModel } : {}),
  }
}
